# Aurora Production Guide

This guide covers a first production deployment of Aurora Media Server from the `NorthernLights` repository.

## Deployment Model

Aurora is one Node.js service plus a PostgreSQL/pgvector database:

- Express serves the API and built React app on `PORT` 3001 by default.
- PostgreSQL with pgvector runs beside it: the Compose bundle's `db` service for the image, or a `music-postgres` container that Aurora manages through Podman or Docker in a development checkout.
- FFmpeg handles decoding, transcoding, HLS, and analysis input.
- A Python 3.14 virtual environment (`essentia-tensorflow==2.1b6.dev1438` and its dependencies, pinned with hashes in `server/workers/requirements.txt`) runs Essentia TensorFlow extraction: Discogs-EffNet plus small classifiers for the Discogs-400 style scores, danceability, acousticness and instrumentalness.
- A reverse proxy should terminate HTTPS in front of Aurora for public access.

## Container Image

The container image is the supported way to run an Aurora server; a checkout is for development (see [From a checkout](#from-a-checkout-development) below). The `Dockerfile` at the repository root builds it, linux/amd64 only:

```bash
podman build --format docker -t aurora \
  --build-arg AURORA_COMMIT=$(git rev-parse HEAD) \
  --build-arg AURORA_BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ) .
```

(`--format docker` keeps the `HEALTHCHECK`; Podman drops it from OCI images. Docker needs no flag.)

The image runs the compiled server as uid 1000 under `tini`, with Node 22, ffmpeg, the Python 3.14 venv for analysis and the PostgreSQL 16 client for backups. It has no compiler, git or npm. The database runs outside it (`AURORA_DB_MANAGED=external`: give it `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`). The root filesystem can be read-only; everything Aurora writes goes to three volumes:

| Volume | Holds | Keep? |
|---|---|---|
| `/data` | art cache, logs, database exports | yes, back it up |
| `/cache` | HLS sessions, temporary files (`TMPDIR=/cache/tmp`) | no |
| `/models` | analysis models, downloaded on first start | no (downloaded again) |

Mount music read-only at the same absolute path it has on the host, so track ids (made from paths) stay the same when a checkout install moves to the image:

```bash
podman run -d --name aurora --read-only -p 3001:3001 \
  -v aurora-data:/data -v aurora-cache:/cache -v aurora-models:/models \
  -v /srv/music:/srv/music:ro,z \
  -e DB_HOST=db -e DB_USER=aurora -e DB_PASSWORD=... -e DB_NAME=aurora \
  aurora
```

On SELinux hosts (Fedora, RHEL) the container may not read the music folder until it is relabelled: `:z` relabels it for shared use, or start the container with `--security-opt label=disable` to leave the files' labels alone. Without either, the scan logs `EACCES` for the folder. `GET /api/live` is the health check; `GET /api/ready` says whether the database, schema and folders are usable.

### Docker Compose

`deploy/compose.yaml` runs Aurora with its database: this release's image, and pgvector on PostgreSQL 16 pinned by digest. Put `compose.yaml` and `.env.example` in a folder of their own (for example `/opt/aurora`): each GitHub release carries them as `aurora-compose-<version>.tar.gz`, set to that release's image (`tar -xzf aurora-compose-<version>.tar.gz -C /opt/aurora`). Then:

```bash
cp .env.example .env          # set AURORA_URL and MUSIC_DIR
mkdir -m 700 secrets
head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > secrets/db_password
chmod 644 secrets/db_password # read by the containers' own users; the folder keeps others out
docker compose up -d          # or: podman compose up -d
```

Open `AURORA_URL` and create the first account. A fresh server asks for its **setup code** first, so whoever reaches it before you can't claim it: Aurora prints the code, and a link that fills it in, to its log (`docker compose logs aurora | grep Setup`). The code works once and changes when Aurora restarts. `AURORA_URL` is the address people type in the browser (`http://192.168.1.10:3001`, or the proxy's `https://` address); Aurora refuses requests from any other address unless it is listed in `AURORA_EXTRA_ORIGINS`.

- **The database** has no published port; only Aurora reaches it, on the project's own network. Its data lives in the `aurora-db` volume. Aurora checks at start that the database has `vector` (0.5.0 or later), `pg_trgm` and `pgcrypto`. If one is missing, `/api/ready` answers `"database": "unsupported"` with the extension's name, and the log says how to fix it.
- **The password** is a file mounted read-only at `/run/aurora/db_password` in both containers, never an environment value. It is a plain bind mount, not Compose `secrets:`: those can't be relabelled, so on SELinux hosts neither container could read them, and Podman keeps `/run/secrets` for its own secrets.
- **Volumes**: `aurora-data` (keep and back up), `aurora-db` (the database; back it up with a database export from Settings, which lands in `aurora-data` under `backups/`), `aurora-cache` and `aurora-models` (both rebuilt when lost). `docker compose down` keeps them; `down -v` deletes them.
- **Restarts**: both containers have `restart: always`. After a restart Aurora finishes the library work that was cut short: a folder walk that didn't finish runs again, then tracks without analysis, loudness or a waveform are done. Docker brings the containers back after a reboot by itself (its service is enabled on install). Podman does so only through `podman-restart.service`, which is off by default: `sudo systemctl enable podman-restart.service` when Podman runs as root, or `systemctl --user enable podman-restart.service` plus `loginctl enable-linger <user>` for rootless Podman. (`always` rather than `unless-stopped`: older Podman, such as 5.4 in Debian 13, starts only `always` containers at boot; newer Podman also starts `unless-stopped` ones. On Docker it means a stack stopped by hand also comes back after a reboot; `docker compose down` keeps it down.)
- **Docker and Podman on one host**: Podman as root doesn't work next to Docker. Docker sets the firewall's `FORWARD` policy to `DROP`, which also drops the traffic between root Podman's containers, so Aurora can't reach its database or the internet ("Connection terminated due to connection timeout"); use one of them, and after removing Docker reboot to clear its rules. Rootless Podman works next to Docker (tested on Debian 13): its containers' traffic doesn't pass that firewall chain.
- **podman-compose 1.3** (Debian 13's package) doesn't replace running containers: after changing `compose.yaml` or `.env`, or to start a new image, run `podman-compose down` and then `podman-compose up -d` (the volumes stay).
- **In a Proxmox LXC container** (common in homelabs): tested unprivileged, Debian 13, with Docker Engine and with Podman as root. The container needs the `nesting` feature (Docker also `keyctl`). Rootless Podman inside an unprivileged LXC doesn't work: the LXC has 65,536 user ids, and rootless Podman needs a range of its own beyond them; run Podman as root there, which is already an unprivileged user on the Proxmox host.
- **Logs** rotate at 10 MB, three files per container (`docker compose logs aurora`); Aurora also keeps its own files in `aurora-data` under `logs/`.

Which runtimes and versions have been tested, and what isn't supported: [server-platform-matrix.md](server-platform-matrix.md).

### Rootless Podman

Rootless Podman runs the whole stack as an ordinary user, with no daemon and no root. Tested with Podman 5.4 (Debian 13) and 6.2 (Fedora), using podman-compose or Docker Compose.

**Setup.** The user needs sub-uid and sub-gid ranges (`grep $USER /etc/subuid /etc/subgid`; most systems add them when the user is created). Either Compose tool works:

- `podman-compose` (Debian: `apt install podman-compose`), used as `podman-compose up -d`; or
- Docker Compose against Podman's socket: `systemctl --user enable --now podman.socket`, then `export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock` and use `docker compose` as usual. `podman compose` runs whichever of the two is installed.

To start the stack at boot: `loginctl enable-linger $USER` and `systemctl --user enable podman-restart.service`.

**User ids.** Aurora runs as uid 1000 inside the container. Rootless Podman maps that to one of your sub-uids (for example 100999), not to you, so:

- The named volumes just work.
- Music readable by others (folders 755, files 644, the usual) works as it is.
- **Music only you can read** (for example mode 700 in your home folder) can't be read: adding the folder says "Aurora's user (uid 1000) can't read this folder". Run Aurora as your own user instead, with a `compose.override.yaml` next to `compose.yaml`:

  ```yaml
  # Rootless Podman: run Aurora as your own user, so it reads what you can.
  services:
    aurora:
      userns_mode: "keep-id:uid=1000,gid=1000"

  # podman-compose: no pod, which refuses a userns_mode of its own.
  x-podman:
    in_pod: false
  ```

  Both Compose tools read the file on their own. Decide before the first start: the volumes take the owner of whichever mapping created them. If you switch later, Aurora stops at start with "The volume belongs to another user than Aurora's". Fix the owner with the stack down (`aurora` is the bundle's project name, so the volumes are `aurora_aurora-data` and so on with either tool):

  ```bash
  # after adding the override: the volumes become yours
  for v in data cache models; do podman unshare chown -R 0:0 "$(podman volume inspect --format '{{.Mountpoint}}' aurora_aurora-$v)"; done
  # after removing it: the volumes go back to the container's uid 1000
  for v in data cache models; do podman unshare chown -R 1000:1000 "$(podman volume inspect --format '{{.Mountpoint}}' aurora_aurora-$v)"; done
  ```

  Never put `:U` on the music mount: Podman would hand your whole library to another owner.

**SELinux** (Fedora, RHEL). The bundle mounts the music folder and the password file with `:z`, which relabels them so the containers can read them; nothing else is needed. Never use `:Z`: it makes a folder one container's only. On file systems that can't be relabelled (NFS, SMB), add `security_opt: ["label=disable"]` to the `aurora` service in `compose.override.yaml` instead.

**Ports.** Rootless Podman can't publish ports below 1024, so Aurora stays on 3001. Put the HTTPS proxy on the host itself (below), or allow low ports with the `net.ipv4.ip_unprivileged_port_start` sysctl.

**Client addresses.** Under rootless Podman every client reaches Aurora from the Compose network's own gateway address. Per-address rate limits, the sign-in log and "nearby" devices then treat everyone as one client. Behind a reverse proxy with `TRUSTED_PROXY_MODE=proxy`, Aurora takes the real address from the proxy.

### Analysis models

Audio analysis needs 11 model files (about 27 MB: Discogs-EffNet and its classifiers, from the Essentia project, CC BY-NC-SA 4.0). They aren't in the image: Aurora downloads them into the `/models` volume on its first start. Each file is pinned by size and sha256 in `server/data/models.manifest.json`; a download is checked before it replaces anything, and a verified file is never downloaded again, so later starts make no network call for them.

If the first download fails (no internet, the model host down), browsing and playback work as usual; analysis waits, and Settings → Library → ML Models shows the error per file. Aurora tries again after 1, 5 and 15 minutes, then every hour, and analyses the waiting tracks once the models are there. **Check again** there hashes every file anew and replaces any that doesn't match.

**Without internet on the server**, fetch the files on another machine and copy them into the volume. On a machine with internet (needs `jq`, `curl`, `sha256sum`):

```bash
mkdir models && cd models
docker run --rm --entrypoint cat ghcr.io/destroptor-spec/aurora:1.0.0 \
  /app/server/data/models.manifest.json > ../models.manifest.json   # the manifest of the release you run
jq -r '.files[].url' ../models.manifest.json | xargs -n1 curl -fsSLO
jq -r '.files[] | "\(.sha256)  \(.filename)"' ../models.manifest.json | sha256sum -c
```

Copy the `models` folder to the server, into the folder with `compose.yaml`, and run there:

```bash
docker compose run --rm --no-deps -v "$PWD/models:/in:ro,z" --entrypoint cp aurora -r /in/. /models/
```

This runs as Aurora's own user, so the files get the right owner. Aurora picks them up at its next retry, or at once with **Check again** or `docker compose restart aurora`. A file that doesn't match the manifest is reported, never used.

## Server Requirements

Recommended baseline:

| Library Size | RAM | CPU | Notes |
|---|---:|---:|---|
| Under 2,000 tracks | 4 GB | 2 threads | Add swap before analysis. |
| 2,000 - 10,000 tracks | 8 GB | 4 threads | Good fit for balanced scanning. |
| 10,000+ tracks | 16 GB+ | 8 threads | Use lower analysis concurrency on small VPS hosts. |

Use at least 4 GB swap on small servers:

```bash
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## From a checkout (development)

A checkout runs Aurora for development and testing; servers run the image. It needs Node.js 22, FFmpeg, Podman or Docker (for the database container Aurora manages), and `uv` for the Python environment:

```bash
git clone https://github.com/destroptor-spec/NorthernLights.git
cd NorthernLights
cp .env.example .env
npm ci
curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
uv venv --python 3.14 .venv
uv pip install --python .venv/bin/python --require-hashes -r server/workers/requirements.txt
npm run build
npx tsx server/index.ts
```

Open `http://localhost:3001` and create the database and admin account. `npm run dev` runs Vite and the server together instead.

## Environment

**With the Compose bundle**, `.env` beside `compose.yaml` only fills in
`compose.yaml` (`AURORA_URL`, `MUSIC_DIR`, `AURORA_PUBLISH`,
`TRUSTED_PROXY_MODE`, `TZ`, `LOG_LEVEL`, the Cast receiver and image). Any
other setting goes in `aurora.env` in the same folder, one `NAME=value` per
line; Aurora's container reads it if it exists. For example:

```bash
JAMBASE_API_KEY=...
AURORA_ANALYSIS_THREADS=4
LOG_SCANNER=1
```

`chmod 600 aurora.env` when it holds a key: the values are visible to anyone
who can inspect the container. The bundle's own values (database, folders,
`SERVER_URL`, `ALLOWED_ORIGINS`, `TRUSTED_PROXY_MODE`) win over the same names
in `aurora.env`. After a change: `docker compose up -d` (podman-compose 1.3:
`down`, then `up -d`).

**In a checkout** (development), the important `.env` values are:

```bash
PORT=3001
ALLOWED_ORIGINS=https://music.example.com
SERVER_URL=https://music.example.com

DB_USER=musicuser
DB_PASSWORD=change-this
# Your own database server's host name or IP address, used as is. localhost
# (the default) connects to 127.0.0.1; set ::1 for IPv6 loopback.
DB_HOST=localhost
DB_PORT=5432
DB_NAME=musicdb
DB_CONTAINER_NAME=music-postgres
DB_DATA_DIR=/home/aurora/aurora-data/postgres
AURORA_DATA_DIR=/home/aurora/aurora-data
```

Notes:

- `ALLOWED_ORIGINS` must include the browser origin that loads the app.
- `SERVER_URL` should be the public HTTPS base URL when using Last.fm or MusicBrainz OAuth.
- Keep `DB_DATA_DIR` and `AURORA_DATA_DIR` on a disk with enough free space.
- Secrets can come from files instead: `DB_PASSWORD_FILE`, `LLM_API_KEY_FILE`, `JAMBASE_API_KEY_FILE`, `AURORA_DB_RECOVERY_TOKEN_FILE`, and the AI providers' keys listed in [AI providers](ai-providers.md) (Docker/Podman secrets). A value set directly wins; a file that can't be read stops the server at start.

### Who runs the database

`AURORA_DB_MANAGED` says who starts and stops PostgreSQL:

- `container` (the default): Aurora finds Podman or Docker on the host and manages its own `music-postgres` container. It restarts a stopped container every 30 s and offers Start/Stop/Create/Recreate in Settings and on the database screen, with `AURORA_DB_RECOVERY_TOKEN` for when the database is down and logins can't be checked.
- `external`: Docker Compose, a database server or anything else runs it. Aurora never looks for or runs a container CLI. It connects, keeps retrying (at most 30 s apart), and notices when the database stops answering (three failed checks, about 30 s), then reconnects by itself. The container controls and the recovery token are off; the database screen says Aurora can't reach the database. Exports and imports run `pg_dump`/`pg_restore` over the network: the image carries them; a checkout needs the PostgreSQL client tools installed (the database's major version or newer). A database you run in a container of your own needs more shared memory than the 64 MB a container gets by default: give it `--shm-size=256m` (`shm_size: 256m` in Compose), as the bundle and the database container Aurora runs itself have. With too little, a big library's pages fail with "could not resize shared memory segment … No space left on device".

Any other value stops the server at start.

### Folders

Every folder Aurora writes to has a setting (`server/config/paths.ts`). Relative paths are taken from the app folder, never from the folder the server was started in. Unset, everything stays where a checkout install has always kept it.

| Setting | Holds | Default |
| --- | --- | --- |
| `AURORA_DATA_DIR` | Parent of the next three | the app folder |
| `ART_CACHE_DIR` | Pre-encoded AVIF covers. Rebuilt by a rescan or Settings → Library → Refresh Metadata, which is slow on a big library, so keep it on a persistent disk | `<data>/art-cache` |
| `DB_EXPORT_DIR` | Database exports | `<data>/backups` |
| `LOG_DIR` | Log files | `<data>/logs` |
| `AURORA_MODELS_DIR` | Analysis models, downloaded on first start | `server/models` |
| `AURORA_CACHE_DIR` | Disposable work files (live HLS segments); stale ones are removed at start | the system temp folder |
| `AURORA_PYTHON` | The Python that runs audio analysis | `.venv/bin/python3`, else `python3` |
| `DB_DATA_DIR` | Data of the Postgres container Aurora manages | `postgres-data` |

At start Aurora creates missing folders and checks it can write to them. It stops with the folder and its setting named if the art cache or the work folder can't be written, and warns for the others.
- Keep `.env` private. It contains secrets.
- OpenSubsonic clients use the same public base URL with `/rest` endpoints. Create per-client API keys in Settings -> API Keys; do not expose Aurora account JWTs to third-party clients. Admins can disable OpenSubsonic client access from Settings -> System -> Service without deleting stored keys.

## Reverse Proxy

Aurora is a single-page app: opening a library view fires several requests in
parallel (artists, albums, genres, plus per-entity art and detail loads). Over
**HTTP/1.1 the browser caps you at ~6 connections per origin**, so those
requests queue behind one another — on large libraries this shows up as long
"Queueing" times in the network panel. Terminating **HTTP/2 or HTTP/3** at your
proxy multiplexes them over a single connection and removes that bottleneck.

Any HTTP/2+ reverse proxy works. Aurora speaks plain HTTP/1.1 to the proxy
over localhost; only the browser-facing hop needs multiplexing. The examples
below are a recommendation, not a requirement.

### With the Compose bundle

Run the proxy on the same host and set three things in `.env`, then
`docker compose up -d` (podman-compose 1.3: `down`, then `up -d`):

```bash
AURORA_URL=https://music.example.com   # the address people open, with https
AURORA_PUBLISH=127.0.0.1:3001          # reachable only through the proxy
TRUSTED_PROXY_MODE=proxy               # take the client's address from the proxy
```

`TRUSTED_PROXY_MODE=proxy` makes Aurora believe the last address in
`X-Forwarded-For`, so it is only safe when nothing can reach Aurora except the
proxy: with Aurora's port open to the LAN, anyone could skip the proxy and
name their own address, and with it their own rate-limit bucket.
`AURORA_PUBLISH=127.0.0.1:3001` closes that. With the default `direct`, every
client looks like the proxy.

Tested with Caddy 2.11.8 in front of the bundle, under Docker and rootless
Podman ([server-platform-matrix.md](server-platform-matrix.md)):

- the page over HTTP/2;
- range requests on direct streams (206 with the exact bytes) and HLS;
- the event stream, with no buffering (Aurora sends a keep-alive every 20 s, so
  idle timeouts don't close it);
- device pairing, whose link uses the proxy's `https://` address;
- both Cast receiver pages;
- the client's real address in `auth.log`, with a forged `X-Forwarded-For`
  from the client ignored.

A fresh server still asks for its setup code behind the proxy.

### Caddy (recommended — automatic HTTPS, HTTP/3 by default)

```caddyfile
music.example.com {
    reverse_proxy 127.0.0.1:3001
}
```

Caddy enables HTTP/2 and HTTP/3 automatically and provisions TLS for you. To be
explicit about protocols, set them in the global options block:

```caddyfile
{
    servers {
        protocols h1 h2 h3
    }
}

music.example.com {
    reverse_proxy 127.0.0.1:3001
}
```

### Nginx

```nginx
server {
    listen 443 ssl;
    http2 on;                      # multiplexing — avoids the 6-connection cap
    server_name music.example.com;

    client_max_body_size 0;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
    }
}
```

`proxy_buffering off` matters: with buffering on, nginx holds back the event
stream (`/api/v1/events`, scan progress), so devices learn about changes late.
Nginx's default 60 s read timeout is fine, since Aurora writes to every event
stream at least every 20 s.

Nginx ships HTTP/3 (QUIC) support in recent versions but it requires extra
`listen ... quic` directives and a compatible build; HTTP/2 alone already
removes the connection-cap bottleneck.

### Behind Cloudflare

If you front the proxy with Cloudflare (or similar), enable **HTTP/3 (with
QUIC)** under *Network* in the dashboard — it's on by default for most zones —
so the browser↔Cloudflare hop is multiplexed regardless of your origin's
protocol.

**Chromecast must be allowed through bot protection.** A Chromecast is a
cookie-less client with a bot-looking user agent, and it fetches everything
through Cloudflare: the receiver page (`/receiver.html` or `/cast-receiver`),
stream audio, HLS segments, and artwork. If **Bot Fight Mode** or any JS
challenge intercepts those requests, the device receives a challenge page
instead of the receiver, and every cast launch times out with
`SESSION_START_FAILED` — while the sender UI still discovers the device
normally, which makes the failure look like a receiver bug. Allow the
Chromecast through: disable Bot Fight Mode for the zone, or add a WAF
exception that skips bot checks for the receiver and `/api/` paths.

Related: Aurora's CSP locks inline scripts to known hashes, which also blocks
the JS-detection beacon Cloudflare injects into HTML responses — so
challenge-based bot scoring never completes for any client. Another reason to
keep JS challenges off this host entirely.

Then set, in the Compose bundle's `.env`:

```bash
AURORA_URL=https://music.example.com
AURORA_PUBLISH=127.0.0.1:3001
TRUSTED_PROXY_MODE=cloudflare   # the client's address from CF-Connecting-IP
```

(A checkout uses `ALLOWED_ORIGINS` and `SERVER_URL` instead of `AURORA_URL`.)

Use Certbot, Caddy, or your platform's TLS tooling to provide HTTPS.

## First Launch Checklist

1. Open Aurora in the browser. (In a development checkout, create or start the PostgreSQL container from the setup screen first; the Compose bundle starts its own database.)
2. Create the first admin account, with the setup code from the server's log (not needed when the browser runs on the server itself).
3. Add music folders in Settings -> Library.
4. Scan the library.
5. Check that the ML models are ready in Settings → Library (they download on the first start).
6. Nothing to run for genres: genres and styles are worked out by themselves from the files' tags and the audio analysis as the scan and analysis go on.
7. Configure LLM provider settings if you want AI playlists.
8. Configure Last.fm, Genius, MusicBrainz, ListenBrainz, JamBase, and Chromecast as needed.

## Updates

**Knowing when there is one.** Once a day Aurora asks GitHub which releases
are published, and **Settings → System → Service** shows the new version with
its release notes and the exact command to run. A server on a stable release
is offered stable releases; one on a preview (`-rc`) is offered newer previews
too. The request is anonymous and sends nothing about the server. Turn it off
there, or for the whole server with `AURORA_UPDATE_CHECK=off` in `aurora.env`.
A release shows up once the maintainer has run it on their own server and
promoted it ([releasing.md](releasing.md)).

### With the Compose bundle

From the folder with `compose.yaml` (with `sudo` if your containers need it):

```bash
./aurora-update 1.0.1            # the release 1.0.1; or a full image name
./aurora-update --check 1.0.1    # only the checks; changes nothing
```

It works with Docker Compose and podman-compose, and picks the one that runs
this stack. In order:

1. **Checks, changing nothing:** the database is up and Aurora is ready; the
   automatic exports aren't failing; there is room for a backup (the database
   plus 256 MB in `/data`) and for the image; the image pulls; it knows enough
   of the schema to use this database (going back to an older release is
   allowed until a migration has broken older versions).
2. **Stops Aurora**, which finishes what it can and stops its jobs, so nothing
   writes during the backup. Open streams end; Aurora is away for about a
   minute or two.
3. **Exports the database** with the current image (label `pre-update`) and
   reads the export back against its manifest.
4. **Points `.env` at the new image** (the old `.env` is kept as
   `.env.before-update`) and starts it. It runs its schema migrations and must
   report ready within 10 minutes (`--timeout`).
5. **If it doesn't:** when the old image can still use the database, it goes
   back to the old image. When a migration has changed the database so the old
   image can't use it, Aurora stays stopped with `.env` back on the old image,
   and the command prints the restore. It never restores a backup on its own.

Exit status: 0 updated; 1 not updated, Aurora as before; 2 the new image
failed and Aurora is back on the old one; 3 Aurora is stopped and needs the
restore. Every run ends with a `result=` line in `aurora-update.log` beside
`compose.yaml`; the container log of a failed start is there too.

Restoring after exit status 3 (the command prints it with the backup's name):

```bash
docker compose run --rm aurora node dist-server/scripts/db-import.js /data/backups/aurora-…-pre-update.dump --keep-secrets
docker compose up -d
```

The import asks before switching and keeps the replaced database as
`aurora_prev_<time>`.

Options: `--yes` (don't ask; needed without a terminal), `--no-pull` (an image
already on this host; `localhost/…` images never pull), `--timeout SEC`,
`--force` (go ahead although Aurora isn't ready now or the automatic exports
fail; the update still makes and checks its own backup).

Good to know:

- It changes the image only. When a release changes `compose.yaml`, its notes
  say so: replace `compose.yaml` from the new bundle first (keep `.env`,
  `aurora.env` and `secrets/`).
- podman-compose recreates both containers when the image changes, so the
  database restarts too; its data stays in its volume.
- The `pre-update` exports count toward the newest 10 kept besides the
  automatic ones.
- Images from before `aurora-update` (1.0.0-rc.7 and older) don't have the
  checks it needs. For those, update by hand once: export (Settings →
  Database → Export now), set `AURORA_IMAGE` in `.env`, then
  `docker compose up -d`.

### From a checkout (development)

```bash
cd NorthernLights
git pull
npm ci
# Recreates the venv when the Python version or Essentia pin changed (safe to repeat)
uv venv --clear --python 3.14 .venv
uv pip install --python .venv/bin/python --require-hashes -r server/workers/requirements.txt
npm run build
```

Then start the server again.

## Backups

Use a database export rather than copying the data directory: it is a
consistent `pg_dump` of the whole database, made while Aurora keeps running,
with a manifest that an import can verify. See
[database_export_import.md](database_export_import.md).

- **Automatically:** every day at 03:00 in the server's time zone, unless
  switched off or moved to another hour in Settings → Database. Settings shows
  when the last one ran, and an error until an export succeeds again after a
  failure (it is tried again after an hour). The newest 7 are kept
  (`DB_EXPORT_KEEP_SCHEDULED`).
- **From the UI:** Settings → Database → Backups → Export now. Exports are kept
  on the server (`/data/backups` in the container, `backups/` in a checkout;
  the newest 10 besides the automatic ones; `DB_EXPORT_KEEP` changes that),
  and each one can be downloaded or deleted. A download is one `.tar` holding
  the dump and its manifest; keep it as it is, the import reads it directly.
- **From the shell:** `docker compose exec aurora node dist-server/scripts/db-export.js --label before-upgrade`
  (in a checkout: `npm run db:export -- --label before-upgrade`). It exits
  non-zero on failure, so scripts can rely on it.

Exports stay on the server's own disk. Copy them somewhere else as well (a
NAS, another machine); a backup on the same disk doesn't survive that disk.

The image carries the PostgreSQL client, so exports work in the Compose bundle
as they are. A development checkout runs `pg_dump` inside the database
container it manages; a checkout with an external database (`DB_HOST`) needs
`pg_dump` installed on the host instead.

Also back up:

- `.env`, and with the Compose bundle also `aurora.env` and `secrets/db_password`
- any manually hosted Chromecast receiver files
- optional logs (`logs/` in the `aurora-data` volume, or in a checkout) if you need diagnostics

`ART_CACHE_DIR` does **not** need backing up — it is a derived cache of pre-encoded covers and rebuilds on the next scan or via Settings → Library → Refresh Metadata.

An export contains the server's secrets (the JWT signing secret and stored API
keys). Store and move it like a password file.

## Moving to a new server

1. **On the old server:** export (Settings → Database → Backups, or from the
   bundle folder
   `docker compose exec aurora node dist-server/scripts/db-export.js --label move`;
   on an older server run from a checkout, `npm run db:export -- --label move`).
   Download it (one `.tar`), or copy both files from the backups folder, the
   `.dump` and its `.json`, to the new server.
2. **On the new server:** set up the Compose bundle ([Docker Compose](#docker-compose))
   and start it once (`docker compose up -d`), so its volumes and database
   exist. Don't create an account. Then `docker compose stop aurora`.
3. **Put the music at the same paths** as on the old server. Track IDs are
   derived from file paths. The import checks every library folder and refuses
   to run if one is missing, before a scan could treat the tracks as deleted.
4. **Import:** copy the files into the `aurora-data` volume's `backups/`
   folder ([production-move.md](production-move.md) has the command and the
   whole move), then
   `docker compose run --rm aurora node dist-server/scripts/db-import.js /data/backups/aurora-….tar --keep-secrets`
   (or the `.dump`, with its `.json` beside it).
   Settings → Database → Backups shows this command for the newest export,
   ready to copy. From a script or an ssh session without a terminal, add `-T`
   after `run` and `--yes` at the end, or it waits for an answer to the switch
   question.
   - The import checks the file against its manifest, and checks the Postgres
     version and pgvector.
   - It restores into a new database and verifies every table's row count.
   - It asks before switching, and keeps the previous database as
     `<name>_prev_<time>`.
   - `--keep-secrets` keeps logins and paired apps working. For a test copy
     use `--rotate-secrets` instead, which gives it its own JWT secret,
     removes app keys and turns Turnstile off.
5. **Carry over the settings** from the old `.env` into the bundle's `.env`
   and `aurora.env` ([production-move.md](production-move.md) maps each one),
   then `docker compose up -d`.

To undo a switch, stop Aurora and rename `<name>_prev_<time>` back to
`<name>` in Postgres.

**Time and space** (restore drill, 2026-12-10: a production export onto empty
volumes on a second host, about 35,000 tracks, a 336 MB export of a 1.2 GB
database): copying the export into the volume took 3 s, the import 97 s with
every table verified, and Aurora was ready 16 s after `up -d`, with every track
still analysed (nothing analysed again). The database volume grew to 2.4 GB
and the export copy took 0.3 GB, so plan about **twice the database's size
plus twice the export's** in free space (a `.tar` is unpacked beside itself
during the import). Covers aren't in the export; they come from the music
files again as pages ask for them. Copying the cover cache (`art-cache` in the
`aurora-data` volume) to the new server is optional and saves rebuilding it
([production-move.md](production-move.md) shows how).

## Health and version

- `GET /api/live`: the process answers (200). Use it for a process supervisor or a container health check.
- `GET /api/ready`: 200 once Aurora can serve listeners (the database answers, the schema is set up, the cover cache and work folder are writable), 503 otherwise. A metadata provider outage never makes it 503. Point a load balancer or an update script at this one.
- `GET /api/version`: version, commit, build date and the database schema for anyone; signed in as an admin you also get runtime, database, model and feature status, including metadata providers that failed in the last 15 minutes.

### Schema migrations

Aurora changes its database's shape through numbered migrations, recorded in the `schema_migrations` table. A new version runs the ones it brings when it starts, before `/api/ready` turns 200; the log names each one (`[DB] Schema migration 0002 …`). Only one Aurora migrates a database at a time: a second one on the same database waits for the first.

`/api/version` shows `schema`: `version` is the newest migration in the database, `known` the newest this Aurora has, `floor` the oldest an Aurora must know to use the database.

If `/api/ready` stays 503:

- `"schema": "failed"`: a migration failed. It was rolled back, so the database is as it was before the update; the log says which migration and why. Go back to the image you ran before (`AURORA_IMAGE` in `.env`), or fix the cause and restart. Aurora also tries again by itself every 30 seconds.
- `"schema": "too-new"`: the database was migrated by a newer Aurora in a way older versions can't use (a migration marked as breaking them). Run that newer image again, or restore the backup taken before the update (Settings → Database, or `db-import.js`, see [Moving to a new server](#moving-to-a-new-server)).

An older image on a database migrated by a newer one is fine as long as `floor` isn't above the older image's `known`; Aurora then runs without changing the schema.

The commit comes from `AURORA_COMMIT`, else a `build-info.json` next to `package.json` (images carry one), else git in a checkout. The build date comes from `AURORA_BUILD_DATE` or `build-info.json`.

## Stopping

On SIGTERM or SIGINT Aurora stops in this order and exits within 7.5 s: it stops accepting connections (`/api/ready` answers 503), ends event streams (clients reconnect on their own), tells scans and analysis to stop, kills its worker processes and every ffmpeg, `pg_dump` and Python process it started, gives requests in flight a moment, and closes the database connection. A second signal exits at once.

Work cut short is not recorded as failed: a track being analysed or measured has nothing stored, and the next scan or analysis picks it up. Docker and Podman give it 10 s before they send SIGKILL; anything else that runs it should give at least 8 s.

## Operations Notes

- Audio analysis is CPU and memory heavy. Start with Balanced or Background CPU usage in Settings.
- Chromecast uses AAC-in-HLS for reliability.
- Hub LLM playlists refresh only for active users on login or Hub access. Prompt-generated playlists are durable.
- OpenSubsonic `/rest` accepts only Aurora API keys when the server-wide OpenSubsonic switch is enabled. Username/password and token/salt Subsonic authentication are disabled.
- If scans fail on unusual filenames, check `scanner.log` (see [Logs](#logs)).

## Logs

Aurora writes and rotates its own logs. The console output is unchanged (`docker compose logs aurora` shows it); Aurora also records it in files under `logs/` (in the image, `/data/logs` in the `aurora-data` volume):

| File | What |
| --- | --- |
| `production.log` | Everything the server records, timestamped, with its level |
| `scanner.log`, `analyzer.log`, `loudness.log` | Each area's errors and warnings, always; its detail when that area's switch is on |
| `hls-server.log`, `hls-sessions/` | Streaming diagnostics |
| `cast-receiver.log`, `auth.log`, `subsonic-api.log` | Cast receiver, sign-ins, Subsonic requests |

**Levels.** Errors and warnings are recorded at every level. Settings → System → Logging → Log level sets the rest: Warnings and errors, Info (the default) or Debug. The switches below it add an area's detail (scanner, analyzer, loudness, HLS, FFmpeg).

**Rotation and expiry.** Each file rotates at 50 MB and keeps 5 files (the current one included); files not written for 30 days are deleted at start and hourly. Only Aurora's own files are touched: anything else you keep in `logs/` stays. With the Compose bundle, set these in `aurora.env` (`LOG_LEVEL` in `.env`); in a checkout, in `.env`:

```bash
LOG_MAX_FILE_MB=50
LOG_KEEP_FILES=5
LOG_RETENTION_DAYS=30
LOG_DIR=./logs        # where the files live (a checkout; the image uses /data/logs)
LOG_LEVEL=info        # the default level until it is set in Settings
```

**The container engine's own copy.** The bundle rotates the console output at 10 MB, three files per container, so nothing is needed.

## Troubleshooting

Check service logs:

```bash
docker compose logs -f aurora                                  # the console
docker compose exec aurora tail -f /data/logs/production.log   # Aurora's own file
```

Check the database container:

```bash
docker compose ps
docker compose logs db
```

Common issues:

- "This address is not allowed": set `AURORA_URL` to the address people use, or add the displayed origin to `AURORA_EXTRA_ORIGINS` in `.env`, then `docker compose up -d` and select Try again.
- Login/OAuth callback mismatch: check `AURORA_URL`.
- Database unavailable: `/api/ready` names the problem (`database`, `schema`); check `docker compose logs db`.
- Analysis returns simulated features: Settings → System → Service → Server shows whether the models and Python are ready; the models download at start and retry on their own.
- Cast fails from another network: make sure the Chromecast can reach your HTTPS domain and any custom receiver origin is allowed.
- Cast launches time out with `SESSION_START_FAILED` even though the device is discovered: if the domain is behind Cloudflare, allow the Chromecast through Bot Fight Mode / JS challenges — see [Behind Cloudflare](#behind-cloudflare).

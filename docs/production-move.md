# Moving an existing install to the containers (M2-6)

A runbook for moving a server that runs Aurora from a checkout (started by pm2 or similar, with the database in a container Aurora starts and watches itself) onto the Compose bundle (`deploy/compose.yaml`): the Aurora image and its own pgvector database. First a rehearsal on a test host from an export, then the move itself (part of milestone M2 in [server-platform.md](server-platform.md), section 8). Move only when every box in section 4 is ticked, with the published release image the move will use.

Music stays where it is and is mounted at the same paths, so track ids, playlists, likes, history and analysis carry over unchanged (PATH-02).

Placeholders: `<prod-host>` is the server today, `<test-host>` the rehearsal machine, `<checkout>` the folder Aurora runs from (where its `.env` is), `<process>` its pm2 process, `music.example.com` the public address, `/path/to/music` each library folder. `music-postgres`, `musicdb` and `musicuser` are the checkout's defaults (`DB_CONTAINER_NAME`, `DB_NAME`, `DB_USER`); use the install's own values where it changed them.

## 0. What moves where

| Today (checkout) | After (bundle, in `/opt/aurora`) |
|---|---|
| `<checkout>`, pm2 process `<process>` | container `aurora` from the image, started at boot by the runtime (Docker's restart policy, or `podman-restart.service`) |
| `music-postgres`: database `musicdb`, user `musicuser`, data in `DB_DATA_DIR` | container `db`: database `aurora`, user `aurora`, volume `aurora-db`; data moved by export and import |
| `.env` | `.env` (the bundle's settings) and `aurora.env` (the rest), section 2 |
| `art-cache/` | `/data/art-cache` in the `aurora-data` volume (copied: rebuilding it takes a full rescan) |
| `logs/` | `/data/logs` (copied, so the receiver and sign-in history stays in one place) |
| `backups/` | `/data/backups` (the move's export goes there) |
| `server/models/` | `/models` (copied, or downloaded again on first start) |
| reverse proxy → port 3001 | unchanged when the bundle runs on the same machine and publishes the same port (`AURORA_PUBLISH`); see section 5.2 for a move to another machine |
| a deploy script that pulls and restarts the checkout | retired; updates are a new image ([releasing.md](releasing.md)) through `aurora-update` |

## 1. Inventory (on prod, read only)

Run on `<prod-host>`, **after `cd <checkout>`** (the `du`, `.env` and `git` lines need it), and keep the answers with your own notes for the move. Nothing here changes anything.

```bash
cat /etc/os-release | head -3; uname -r; nproc; free -h | sed -n 2p
podman --version; docker --version 2>/dev/null; podman-compose --version 2>/dev/null | tail -1
podman ps -a --format '{{.Names}} {{.Image}} {{.Status}}'      # rootless? music-postgres listed here = yes
podman inspect music-postgres --format '{{.HostConfig.RestartPolicy.Name}} {{.ImageName}}'
podman exec music-postgres psql -U musicuser -d musicdb -tAc "select version(); select extversion from pg_extension where extname='vector'; select pg_size_pretty(pg_database_size('musicdb'));"
podman exec music-postgres psql -U musicuser -d musicdb -tAc "select path from directories"   # the library folders
for d in $(podman exec music-postgres psql -U musicuser -d musicdb -tAc "select path from directories"); do findmnt -T "$d" -o TARGET,SOURCE,FSTYPE,OPTIONS | tail -1; done
du -sh art-cache logs backups server/models postgres-data 2>/dev/null; df -h ~ /var
grep -vE '^\s*(#|$)' .env | cut -d= -f1          # setting NAMES only, never the values
git log -1 --format='%h %s'; pm2 ls; pm2 startup 2>&1 | head -2; systemctl --user is-enabled podman-restart.service; loginctl show-user $USER -p Linger; timedatectl show -p Timezone --value
```

With Docker instead of Podman, use `docker` in the same commands. Also note where the reverse proxy runs (this host or another) and its upstream address for Aurora.

## 2. Settings: from the old `.env` to the bundle

Take each name the inventory listed and put it where this table says. Values are copied by hand on `<prod-host>`; they never go through chat, git or the test host unless the row says so.

| Old `.env` | In the bundle |
|---|---|
| `ALLOWED_ORIGINS`, `SERVER_URL` | `.env`: `AURORA_URL=https://music.example.com` (sets both); more origins in `AURORA_EXTRA_ORIGINS` |
| `PORT` | `.env`: `AURORA_PUBLISH=<the port the proxy forwards to>` (Aurora listens on 3001 inside). A proxy on the same machine: `127.0.0.1:3001`, so nothing else reaches the port. A proxy on another machine: the port alone (published on the machine's addresses) |
| `TRUSTED_PROXY_MODE` | `.env`, same value |
| `CAST_RECEIVER_APP_ID`, `CAST_RECEIVER_ORIGIN` | `.env`, same values |
| `TZ`, `LOG_LEVEL` | `.env`, same values. Without `TZ` the checkout used the host's zone, but the container defaults to UTC: set `TZ=` to `timedatectl show -p Timezone --value` |
| `JAMBASE_API_KEY`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL_NAME`, `AURORA_ANALYSIS_THREADS`, `LOG_SCANNER`, `LOG_ANALYZER`, `LOG_LOUDNESS`, `LOG_HLS`, `LOG_FFMPEG`, `LOG_MAX_FILE_MB`, `LOG_KEEP_FILES`, `LOG_RETENTION_DAYS`, `DB_EXPORT_KEEP`, `DB_SLOW_QUERY_MS`, `DB_LEAK_TIMEOUT_MS` | `aurora.env`, same values (`chmod 600 aurora.env`). An LLM key saved in Settings wins over the env anyway |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME`, `DB_PASSWORD` | dropped: the bundle's database, with a new password in `secrets/db_password` |
| `DB_CONTAINER_NAME`, `DB_DATA_DIR`, `PODMAN_PATH`, `DOCKER_PATH`, `AURORA_DB_RECOVERY_TOKEN`, `AURORA_DB_MANAGED` | dropped: the image doesn't run containers |
| `AURORA_DATA_DIR`, `ART_CACHE_DIR`, `DB_EXPORT_DIR`, `LOG_DIR`, `AURORA_MODELS_DIR`, `AURORA_CACHE_DIR`, `AURORA_PYTHON`, `NODE_ENV` | dropped: the image sets them |
| anything else | check [production_guide.md](production_guide.md) before the rehearsal |

Secrets that live in the database (the JWT secret, Last.fm, MusicBrainz, Genius, YouTube and Turnstile keys, app and Subsonic keys) move with the export.

## 3. Rehearsal on a test host

Prod only gives an export. Everything else happens on `<test-host>`, which needs Docker or Podman (see [server-platform-matrix.md](server-platform-matrix.md)), the music at the same paths, and free disk for the export, the database (about 1.5× its size while indexes build), the cover cache and the models.

1. **Export on prod.** While prod runs (a consistent snapshot; nothing stops):

   ```bash
   cd <checkout> && npx tsx scripts/db-export.ts --label rehearsal
   ```

   It prints the file name: `backups/aurora-<time>-<commit>-rehearsal.dump`, with a `.json` manifest beside it. The export holds every secret in the database: copy it like a password file, and delete the test copy after the rehearsal.

2. **Copy to the test host**: the `.dump` and `.json` into a private folder (`mkdir -m 700 ~/import`), plus the cover cache. Use the exact name the export printed, so an older export in `backups/` isn't copied too:

   ```bash
   scp <prod-user>@<prod-host>:'<checkout>/backups/aurora-<time>-<commit>-rehearsal.*' ~/import/
   ssh <prod-user>@<prod-host> 'tar -C <checkout>/art-cache -cf - .' > ~/import/art-cache.tar
   ```

   Or, from a workstation that reaches both hosts, without letting them reach each other (`scp -3` routes the copy through the workstation; give the test host's key with `-i` so only one host asks for a password, since two prompts at once in a pipe read the same keyboard):

   ```bash
   scp -3 -i <test-host key> '<prod-user>@<prod-host>:<checkout>/backups/aurora-<time>-<commit>-rehearsal.*' <user>@<test-host>:import/
   ssh <prod-user>@<prod-host> 'tar -C <checkout>/art-cache -cf - .' | ssh -i <test-host key> <user>@<test-host> 'cat > import/art-cache.tar'
   ```

   Without an SSH key for either host, a pipe between two hosts that both ask for a password fails (both prompts read the same keyboard). Copy in two hops through the workstation instead, one password at a time, into a private folder there that you delete afterwards:

   ```bash
   mkdir -m 700 ~/aurora-copy && cd ~/aurora-copy
   scp '<prod-user>@<prod-host>:<checkout>/backups/aurora-<time>-<commit>-rehearsal.*' .
   ssh <prod-user>@<prod-host> 'tar -C <checkout>/art-cache -cf - .' > art-cache.tar
   scp aurora-*-rehearsal.* art-cache.tar <user>@<test-host>:import/
   cd && rm -rf ~/aurora-copy
   ```

3. **Music at the same paths**, read only, on `<test-host>`: mount the same share at the same absolute path (or the same folder layout from a copy). The import refuses to run while a library folder is missing, so a scan can't take the tracks for deleted. When the music lives on a Proxmox host (for example a virtiofs share into the production VM), an LXC test host on the same node can see the same folder through a read-only bind mount: `pct set <ctid> -mp0 <host folder>,mp=/path/to/music,ro=1` on the Proxmox host (then restart the container). In an unprivileged container the files show as owned by `nobody`, which is fine as long as the library is readable by everyone.

4. **The bundle** in `/opt/aurora` ([production_guide.md](production_guide.md), "Docker Compose"), with `.env`:

   ```bash
   AURORA_URL=http://<test-host>:3001
   MUSIC_DIR=/path/to/music        # one line under volumes: in compose.yaml per extra folder
   AURORA_IMAGE=<the image to rehearse>
   ```

   No `TRUSTED_PROXY_MODE` and no `aurora.env` keys from prod: the test copy talks to nobody on prod's behalf. Use `docker compose`, or `podman-compose` (1.3: `down` before every `up -d` after a change).

5. **Database first, then the export and covers into the volume, then the import.** The copy runs as the container's root and hands the files to Aurora's user, so it works under every runtime:

   ```bash
   docker compose up -d db
   docker compose run --rm --no-deps --user 0 -v "$HOME/import:/in:ro,z" --entrypoint sh aurora -c \
     'mkdir -p /data/backups && cp /in/*.dump /in/*.json /data/backups/ && chown -R 1000:1000 /data/backups && chmod 700 /data/backups && chmod 600 /data/backups/*'
   docker compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
     'mkdir -p /data/art-cache && tar -xf - -C /data/art-cache && chown -R 1000:1000 /data/art-cache' < ~/import/art-cache.tar
   time docker compose run --rm aurora node dist-server/scripts/db-import.js /data/backups/aurora-<…>-rehearsal.dump --rotate-secrets --yes
   ```

   podman-compose 1.3 prints "the container name "aurora_db_1" is already in use" before the import starts: it tries to start the database again for `run`. Harmless.

   `--rotate-secrets` because this is a test copy: it gets its own JWT secret (prod's sessions don't work on it), app and Subsonic keys are removed and Turnstile is off. Passwords stay, so everyone signs in with their usual one. The import checks the dump against its manifest, restores into a new database, verifies every table's row count and switches; the empty database the bundle made is kept as `aurora_prev_<time>` (drop it later).

6. **Start**: `docker compose up -d`, then watch `docker compose logs -f aurora` until `/api/ready` answers 200.

7. **Don't make it talk for prod.** Last.fm and ListenBrainz scrobbling and the provider keys came along. Check playback with `curl` (section 4), which scrobbles nothing. To play in a browser, first turn scrobbling off for your account on the test copy. The copy's background jobs also ask MusicBrainz and the other providers, and when the test host shares prod's public address, MusicBrainz starts answering 503 within minutes; keep the copy up only as long as the checks take.

   For the API checks, a throwaway admin account on the copy, removed afterwards (nobody's password is needed, and it has no scrobble links): hash a random password with the image's bcrypt (`docker compose exec -T -w /app aurora node -e '…require("bcrypt").hash(s,12)…'`), send `insert into users (username, password_hash, role) values ('rehearsal-check', '<hash>', 'admin')` to `psql` **on stdin** (a hash in a double-quoted remote command loses its `$` parts), then sign in with `POST /api/auth/login`.

8. **Afterwards**: `docker compose down -v`, and delete `~/import` and the export on the test host.

## 4. Rehearsal checklist

Every line must pass before the move.

- [ ] The import ends with "Verified N tables against the manifest" (row counts equal prod's at export time).
- [ ] `/api/ready` is 200 within a minute; `/api/version` shows the rehearsed image.
- [ ] Counts equal the manifest's `rowCounts` after the first start: `users`, `tracks`, `track_features` (and `is_simulated` ones), `track_style_scores`, `track_moods`, `playlists`, `playlist_tracks`, `user_loved_tracks`, `user_playback_stats`:

  ```bash
  docker compose exec db psql -U aurora -c "select (select count(*) from users) users, (select count(*) from tracks) tracks, (select count(*) from track_features) features, (select count(*) from track_features where is_simulated) simulated, (select count(*) from playlists) playlists, (select count(*) from playlist_tracks) playlist_tracks, (select count(*) from user_loved_tracks) loved"
  ```

- [ ] A full rescan of every library folder (Settings → Library → Rescan) reports **0 removed** and only tracks added since the export; afterwards the count of analysed tracks hasn't grown by more than the new tracks (nothing analysed again). `removed 0` with `removalSkipped: null` means the walk found every stored path, i.e. the paths line up.
- [ ] Only `genres` may be lower than the manifest after the first start: the startup migration fills in missing artist/album/genre links and then purges unused genres, as every restart of the old install does.
- [ ] Sign in with your usual password; your playlists, likes and recently played are there; the Hub and an artist page load; covers appear at once (the copied cache), not slowly one by one.
- [ ] Playback: three tracks, one with non-ASCII letters in its path, over HLS and over the direct stream with a range request:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' -r 1000-1999 -H "authorization: Bearer $T" "http://<test-host>:3001/api/stream?pathB64=<tracks.path, URL-encoded>"   # 206
  ```

- [ ] The models are ready (Settings → Library), downloaded or copied.
- [ ] The log has no errors from the first start (`docker compose logs aurora | grep -iE 'error|failed'`).
- [ ] `docker compose restart aurora` comes back ready; a reboot of the test host brings both containers back.
- [ ] Recorded in your notes: export size, import time, time from `up -d` to ready, disk used (`docker system df -v` or `podman system df -v`), peak memory during the import. Their sum is the move's downtime, plus the checks in section 5.3.

## 5. The move

### 5.1 Before the day

- [ ] Section 4 is all green with the release image the move will use (a published `ghcr.io/destroptor-spec/aurora` tag).
- [ ] The image contains everything prod runs: `git merge-base --is-ancestor <prod commit> <image commit>` succeeds, so the move never takes a feature or schema statement away. Don't deploy the checkout again between the rehearsal and the move.
- [ ] On the machine that will run the bundle: the runtime is installed (Docker Engine with Compose, or Podman with `podman-compose` 1.3.0 or Docker Compose on its socket; [production_guide.md](production_guide.md) "Rootless Podman"), it starts containers at boot (Docker's service enabled, or linger and `podman-restart.service`), and the image is there (`docker pull` / `podman pull`).
- [ ] `/opt/aurora` has the bundle, a new `secrets/db_password`, `.env` and `aurora.env` from section 2, and a `volumes:` line per library folder. Not started yet.
- [ ] Free disk: the export, the new database (≈ the old one), the cover cache copy, the models.
- [ ] A quiet time; the expected downtime is the rehearsal's export + import + start, plus 15 minutes of checks.

### 5.2 The switch (downtime starts)

On the same machine:

```bash
cd <checkout>
pm2 stop <process>                                       # nobody writes any more
npx tsx scripts/db-export.ts --label move                # from music-postgres, which keeps running
mkdir -m 700 ~/import && cp backups/aurora-*-move.* ~/import/
cd /opt/aurora
docker compose up -d db                                  # or: podman-compose up -d db
docker compose run --rm --no-deps --user 0 -v "$HOME/import:/in:ro,z" --entrypoint sh aurora -c \
  'mkdir -p /data/backups && cp /in/*.dump /in/*.json /data/backups/ && chown -R 1000:1000 /data/backups && chmod 700 /data/backups && chmod 600 /data/backups/*'
tar -C <checkout>/art-cache -cf - . | docker compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
  'mkdir -p /data/art-cache && tar -xf - -C /data/art-cache && chown -R 1000:1000 /data/art-cache'
tar -C <checkout>/logs -cf - . | docker compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
  'mkdir -p /data/logs && tar -xf - -C /data/logs && chown -R 1000:1000 /data/logs'
tar -C <checkout>/server/models -cf - . | docker compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
  'tar -xf - -C /models && chown -R 1000:1000 /models'
docker compose run --rm aurora node dist-server/scripts/db-import.js /data/backups/aurora-<…>-move.dump --keep-secrets --yes
docker compose up -d
```

If the export fails with `ECONNREFUSED` on the database port although `podman ps` lists `music-postgres` as running with its port: the port's forwarding can stop along with the process that started the container (the checkout starts it itself under rootless Podman). `podman restart music-postgres`, then export again; Aurora is stopped, so nothing writes in between.

`--keep-secrets` this time: the same JWT secret, app keys, Subsonic keys and Turnstile keys, so every signed-in device, the apps and Subsonic clients keep working without signing in again. The proxy keeps forwarding to the same port, now served by the container. If that port ever differs, fix `AURORA_PUBLISH`, not the proxy.

**Moving to another machine at the same time** (a new VM or container with the music at the same paths): run the `pm2 stop` and the export on the old machine, copy the `.dump` and `.json`, the cover cache, the logs and the models across as in section 3 step 2 (into `~/import` on the new machine, then into the volumes with the commands above), import, `up -d`, and only then point the proxy's upstream at the new machine. The old machine stays as it was, which makes the rollback in 5.5 a matter of pointing the proxy back. If the new machine takes over the old one's address instead, the proxy stays as it is; the old machine must give up that address first (shut down or renumbered), and the rollback means handing the address back.

### 5.3 Checks (downtime ends when these pass)

- [ ] `curl -s http://127.0.0.1:3001/api/ready` → 200 (or the published address); `https://music.example.com` loads through the proxy. A 502 there while `127.0.0.1` answers usually means the proxy can't reach the port: with the proxy on another machine, `AURORA_PUBLISH` must not be `127.0.0.1:3001` (`docker port aurora-aurora-1` should show `0.0.0.0:3001`); then check the machine's firewall for that port.
- [ ] Sign in (Turnstile shows and passes, if on); a device that was already signed in still is.
- [ ] Playlists, likes and recently played; covers appear at once.
- [ ] Play on the web, on a phone, and in a Subsonic client (its key kept).
- [ ] **Cast** to a receiver you use: the receiver page loads and plays (it comes through the proxy as before; nothing about it changes, so a failure here means rollback, not a fix).
- [ ] `/data/logs/auth.log` shows real client addresses (`TRUSTED_PROXY_MODE` carried over).
- [ ] The section 4 counts equal the move export's manifest.

### 5.4 Retire the old setup (once the checks pass)

```bash
pm2 save                                          # records <process> as stopped (kept, for rollback)
podman stop music-postgres                        # kept, stopped, for rollback
```

Keep `<checkout>`, the database files (`DB_DATA_DIR`) and `music-postgres` for two weeks. Check that nothing starts them at boot (`podman inspect music-postgres --format '{{.HostConfig.RestartPolicy.Name}}'` should say `no`). After two weeks: `pm2 delete <process> && pm2 save`, `podman rm music-postgres`, remove the database files and the checkout.

### 5.5 Rollback

Any failed check in 5.3, or a problem in the first two weeks:

```bash
cd /opt/aurora && docker compose down             # volumes stay
podman start music-postgres
cd <checkout> && pm2 start <process>
```

After a move to another machine: `docker compose down` there, then on the old machine start `music-postgres` and the process, and point the proxy back.

The old database is exactly as it was at `pm2 stop`. Changes made on the containers since then (plays, likes, new playlists) are lost unless they are exported from the bundle first and imported back: `docker compose exec aurora node dist-server/scripts/db-export.js --label rollback`, copy it out of the volume, then from the checkout, with `<process>` stopped in pm2, `npm run db:import -- <dump> --keep-secrets` (it keeps the replaced database as `musicdb_prev_<time>`).

## 6. After the move

- Updates: `./aurora-update <version>` in `/opt/aurora` (production_guide.md, "Updates"). It makes and checks a backup first, and goes back to the old image when the new one doesn't get ready.
- Exports, the daily ones included, land in the `aurora-data` volume under `backups/`; copy them off the host as well.
- Retire whatever deployed the checkout, so nobody deploys it again by habit.

## 7. Reference

What a rehearsal on a library of about 35,000 tracks (a 1.2 GB database) took, with a branch image on an LXC test host: export a 336 MB file in about 45 s while the old install kept running; copy it and the cover cache (370 MB) in about a minute; import in about 2 minutes with every table verified (peak memory 450 MB, the database volume about 2.2 GB); ready 25 s after `up -d`; a rescan of every folder found every stored path (0 added, removed or moved). That puts the move's downtime at about **5 minutes**, plus the checks in section 5.3. The restore drill in [production_guide.md](production_guide.md) ("Moving to a new server") has the space needed.

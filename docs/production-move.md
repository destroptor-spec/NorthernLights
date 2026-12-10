# Moving production to the containers (M2-6)

Status: written 2026-12-09, inventory taken 2026-12-10, **rehearsal passed 2026-12-10** with a branch image (section 7). Decided 2026-12-10: the rehearsal runs now with an image built from the branch, on the LXC test host; **the move itself waits for a published release image** (after M3), and the rehearsal is repeated briefly with that image first. Until the move, prod keeps deploying `main` with `scripts/deploy-prod.sh`. One runbook for the whole move ([server-platform-m0.md](server-platform-m0.md), M2-6): first a rehearsal on a test host from a production export, then the move itself. The move happens only when every box in section 4 is ticked.

Production today is a checkout run by pm2, with its database in a Podman container (`music-postgres`) that Aurora starts and watches itself. After the move it is the Compose bundle (`deploy/compose.yaml`): the Aurora image and its own pgvector database. Music stays where it is and is mounted at the same paths, so track ids, playlists, likes, history and analysis carry over unchanged (PATH-02).

`<prod-host>` and `<test-host>` stand for the two machines, `music.example.com` for the public address, `/path/to/music` for each library folder.

## 0. What moves where

| Today (checkout) | After (bundle, in `/opt/aurora`) |
|---|---|
| `~/NorthernLights`, pm2 process `northernlights` (no pm2 startup script: nothing starts it at boot) | container `aurora` from the image, started at boot by `podman-restart.service --user` |
| `music-postgres`: database `musicdb`, user `musicuser`, data in `postgres-data/` | container `db`: database `aurora`, user `aurora`, volume `aurora-db`; data moved by export and import |
| `.env` | `.env` (the bundle's settings) and `aurora.env` (the rest), section 2 |
| `art-cache/` | `/data/art-cache` in the `aurora-data` volume (copied: rebuilding it takes a full rescan) |
| `logs/` | `/data/logs` (copied, so the receiver and sign-in history stays in one place) |
| `backups/` | `/data/backups` (the move's export goes there) |
| `server/models/` | `/models` (copied, or downloaded again on first start) |
| Caddy (on another host) → prod's port 3001 | unchanged: Aurora is published on port 3001 of the VM (`AURORA_PUBLISH=3001`) |
| `scripts/deploy-prod.sh` | retired; updates are a new image ([releasing.md](releasing.md)) through `aurora-update` |

## 1. Inventory (on prod, read only)

Run on `<prod-host>`, **after `cd ~/NorthernLights`** (the `du`, `.env` and `git` lines need it), and write the answers into section 7. Nothing here changes anything.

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

Also note: where Caddy runs (this host or another), and its upstream address for Aurora.

## 2. Settings: from prod's `.env` to the bundle

Take each name the inventory listed and put it where this table says. Values are copied by hand on `<prod-host>`; they never go through chat, git or the test host unless the row says so.

| Prod `.env` | In the bundle |
|---|---|
| `ALLOWED_ORIGINS`, `SERVER_URL` | `.env`: `AURORA_URL=https://music.example.com` (sets both); more origins in `AURORA_EXTRA_ORIGINS` |
| `PORT` | `.env`: `AURORA_PUBLISH=<the port Caddy proxies to>` (3001). Caddy runs on another host, so publish on the VM's addresses, not `127.0.0.1` (Aurora listens on 3001 inside) |
| `TRUSTED_PROXY_MODE` (`cloudflare`) | `.env`, same value |
| `CAST_RECEIVER_APP_ID`, `CAST_RECEIVER_ORIGIN` | `.env`, same values |
| `TZ`, `LOG_LEVEL` | `.env`, same values. Prod has no `TZ` (it uses the VM's zone); the container defaults to UTC, so set `TZ=` to `timedatectl show -p Timezone --value` |
| `JAMBASE_API_KEY`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL_NAME`, `AURORA_ANALYSIS_THREADS`, `LOG_SCANNER`, `LOG_ANALYZER`, `LOG_LOUDNESS`, `LOG_HLS`, `LOG_FFMPEG`, `LOG_MAX_FILE_MB`, `LOG_KEEP_FILES`, `LOG_RETENTION_DAYS`, `DB_EXPORT_KEEP`, `DB_SLOW_QUERY_MS`, `DB_LEAK_TIMEOUT_MS` | `aurora.env`, same values (`chmod 600 aurora.env`). An LLM key saved in Settings wins over the env anyway |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME`, `DB_PASSWORD` | dropped: the bundle's database, with a new password in `secrets/db_password` |
| `DB_CONTAINER_NAME`, `DB_DATA_DIR`, `PODMAN_PATH`, `DOCKER_PATH`, `AURORA_DB_RECOVERY_TOKEN`, `AURORA_DB_MANAGED` | dropped: the image doesn't run containers |
| `AURORA_DATA_DIR`, `ART_CACHE_DIR`, `DB_EXPORT_DIR`, `LOG_DIR`, `AURORA_MODELS_DIR`, `AURORA_CACHE_DIR`, `AURORA_PYTHON`, `NODE_ENV` | dropped: the image sets them |
| anything else | ask before the rehearsal |

Secrets that live in the database (the JWT secret, Last.fm, MusicBrainz, Genius, YouTube and Turnstile keys, app and Subsonic keys) move with the export.

## 3. Rehearsal on a test host

Prod only gives an export. Everything else happens on `<test-host>`, which needs Docker or Podman (see [server-platform-matrix.md](server-platform-matrix.md)), the music at the same paths, and free disk for the export, the database (about 1.5× its size while indexes build), the cover cache and the models.

1. **Export on prod.** While prod runs (a consistent snapshot; nothing stops):

   ```bash
   cd ~/NorthernLights && npx tsx scripts/db-export.ts --label rehearsal
   ```

   It prints the file name: `backups/aurora-<time>-<commit>-rehearsal.dump`, with a `.json` manifest beside it. The export holds every secret in the database: copy it like a password file, and delete the test copy after the rehearsal.

2. **Copy to the test host**: the `.dump` and `.json` into a private folder (`mkdir -m 700 ~/import`), plus the cover cache:

   ```bash
   scp <prod-user>@<prod-host>:'NorthernLights/backups/aurora-*-rehearsal.*' ~/import/
   ssh <prod-user>@<prod-host> 'tar -C NorthernLights/art-cache -cf - .' > ~/import/art-cache.tar
   ```

   Or, from a workstation that reaches both hosts, without letting them reach each other (`scp -3` routes the copy through the workstation; give the test host's key with `-i` so only one host asks for a password, since two prompts at once in a pipe read the same keyboard):

   ```bash
   scp -3 -i <test-host key> '<prod-user>@<prod-host>:NorthernLights/backups/aurora-*-rehearsal.*' <user>@<test-host>:import/
   ssh <prod-user>@<prod-host> 'tar -C NorthernLights/art-cache -cf - .' | ssh -i <test-host key> <user>@<test-host> 'cat > import/art-cache.tar'
   ```

3. **Music at the same paths**, read only, on `<test-host>`: mount the same share at the same absolute path (or the same folder layout from a copy). The import refuses to run while a library folder is missing, so a scan can't take the tracks for deleted. Prod's music is a virtiofs share from its Proxmox host at `/mnt/music`; for an LXC test host on the same node, add a read-only bind mount of the same host folder on the Proxmox host: `pct set <ctid> -mp0 <host folder>,mp=/mnt/music,ro=1` (then restart the container). In an unprivileged container the files show as owned by `nobody`, which is fine: the library is readable by everyone.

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

7. **Don't make it talk for prod.** Last.fm and ListenBrainz scrobbling and the provider keys came along. Check playback with `curl` (section 4), which scrobbles nothing. To play in a browser, first turn scrobbling off for your account on the test copy. The copy's background jobs also ask MusicBrainz and the other providers from the same public address as prod (the 2026-12-10 rehearsal got MusicBrainz 503s within minutes), so keep the copy up only as long as the checks take.

   For the API checks, a throwaway admin account on the copy, removed afterwards (nobody's password is needed, and it has no scrobble links): hash a random password with the image's bcrypt (`podman exec -i -w /app aurora node -e '…require("bcrypt").hash(s,12)…'`), send `insert into users (username, password_hash, role) values ('rehearsal-check', '<hash>', 'admin')` to `psql` **on stdin** (a hash in a double-quoted remote command loses its `$` parts), then sign in with `POST /api/auth/login`.

8. **Afterwards**: `docker compose down -v`, and delete `~/import` and the export on the test host.

## 4. Rehearsal checklist

Write the numbers into section 7. Every line must pass before the move.

- [ ] The import ends with "Verified N tables against the manifest" (row counts equal prod's at export time).
- [ ] `/api/ready` is 200 within a minute; `/api/version` shows the rehearsed image.
- [ ] Counts equal the manifest's `rowCounts` after the first start: `users`, `tracks`, `track_features` (and `is_simulated` ones), `track_style_scores`, `track_moods`, `playlists`, `playlist_tracks`, `user_loved_tracks`, `user_playback_stats`:

  ```bash
  docker compose exec db psql -U aurora -c "select (select count(*) from users) users, (select count(*) from tracks) tracks, (select count(*) from track_features) features, (select count(*) from track_features where is_simulated) simulated, (select count(*) from playlists) playlists, (select count(*) from playlist_tracks) playlist_tracks, (select count(*) from user_loved_tracks) loved"
  ```

- [ ] A full rescan of every library folder (Settings → Library → Rescan) reports **0 removed** and only tracks added since the export; afterwards the count of analysed tracks hasn't grown by more than the new tracks (nothing analysed again). `removed 0` with `removalSkipped: null` means the walk found every stored path, i.e. the paths line up.
- [ ] Only `genres` may be lower than the manifest after the first start: the startup migration fills in missing artist/album/genre links and then purges unused genres, as every prod restart does.
- [ ] Sign in with your usual password; your playlists, likes and recently played are there; the Hub and an artist page load; covers appear at once (the copied cache), not slowly one by one.
- [ ] Playback: three tracks, one with non-ASCII letters in its path, over HLS and over the direct stream with a range request:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' -r 1000-1999 -H "authorization: Bearer $T" "http://<test-host>:3001/api/stream?pathB64=<tracks.path, URL-encoded>"   # 206
  ```

- [ ] The models are ready (Settings → Library), downloaded or copied.
- [ ] The log has no errors from the first start (`docker compose logs aurora | grep -iE 'error|failed'`).
- [ ] `docker compose restart aurora` comes back ready; a reboot of the test host brings both containers back.
- [ ] Recorded: export size, import time, time from `up -d` to ready, disk used (`docker system df -v` or `podman system df -v`), peak memory during the import.

## 5. The move

### 5.1 Before the day

- [ ] Section 4 is all green, and repeated with the release image the move will use (a published `ghcr.io/destroptor-spec/aurora` tag).
- [ ] The image contains everything prod runs: `git merge-base --is-ancestor <prod commit> <image commit>` succeeds, so the move never takes a feature or schema statement away.
- [ ] On `<prod-host>`: the runtime is installed (rootless Podman 5.4 as the prod user already runs `music-postgres`; add `sudo apt install podman-compose` (1.3.0, the tested pair) or Docker Compose with the socket, [production_guide.md](production_guide.md) "Rootless Podman"), linger and `podman-restart.service --user` are on, and the image is there (`podman pull`, or `podman load` from the test host).
- [ ] `/opt/aurora` has the bundle, `secrets/db_password`, `.env` and `aurora.env` from section 2, and a `volumes:` line per library folder. Not started yet.
- [ ] Free disk on prod: the export, the new database (≈ the old one), the cover cache copy, the models.
- [ ] A quiet time; the expected downtime is the rehearsal's export + import + start, plus 15 minutes of checks.

### 5.2 The switch (downtime starts)

```bash
cd ~/NorthernLights
pm2 stop northernlights                                  # nobody writes any more
npx tsx scripts/db-export.ts --label move                # from music-postgres, which keeps running
mkdir -m 700 ~/import && cp backups/aurora-*-move.* ~/import/
cd /opt/aurora
podman-compose up -d db                                  # or: docker compose up -d db
podman-compose run --rm --no-deps --user 0 -v "$HOME/import:/in:ro,z" --entrypoint sh aurora -c \
  'mkdir -p /data/backups && cp /in/*.dump /in/*.json /data/backups/ && chown -R 1000:1000 /data/backups && chmod 700 /data/backups && chmod 600 /data/backups/*'
tar -C ~/NorthernLights/art-cache -cf - . | podman-compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
  'mkdir -p /data/art-cache && tar -xf - -C /data/art-cache && chown -R 1000:1000 /data/art-cache'
tar -C ~/NorthernLights/logs -cf - . | podman-compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
  'mkdir -p /data/logs && tar -xf - -C /data/logs && chown -R 1000:1000 /data/logs'
tar -C ~/NorthernLights/server/models -cf - . | podman-compose run --rm -T --no-deps --user 0 --entrypoint sh aurora -c \
  'tar -xf - -C /models && chown -R 1000:1000 /models'
podman-compose run --rm aurora node dist-server/scripts/db-import.js /data/backups/aurora-<…>-move.dump --keep-secrets --yes
podman-compose up -d
```

`--keep-secrets` this time: the same JWT secret, app keys, Subsonic keys and Turnstile keys, so every signed-in device, the apps and Symfonium keep working without signing in again. Caddy, on its own host, keeps forwarding to the VM's port 3001, now served by the container: no change there. If that port ever differs, fix `AURORA_PUBLISH`, not Caddy.

### 5.3 Checks (downtime ends when these pass)

- [ ] `curl -s http://127.0.0.1:3001/api/ready` → 200; `https://music.example.com` loads through Cloudflare and Caddy.
- [ ] Sign in (Turnstile shows and passes); a device that was already signed in still is.
- [ ] Playlists, likes and recently played; covers appear at once.
- [ ] Play on the web, on a phone, and in Symfonium (its Subsonic key kept).
- [ ] **Cast** to the usual receiver: the receiver page loads and plays (it comes through Cloudflare and Caddy as before; nothing about it changes, so a failure here means rollback, not a fix).
- [ ] `/data/logs/auth.log` shows real client addresses (`TRUSTED_PROXY_MODE=cloudflare` carried over).
- [ ] The section 4 counts equal the move export's manifest.

### 5.4 Retire the old setup (once the checks pass)

```bash
pm2 save                                          # records northernlights as stopped (kept, for rollback)
podman stop music-postgres                        # kept, stopped, for rollback
```

Keep `~/NorthernLights`, the database files (`DB_DATA_DIR`) and `music-postgres` for two weeks. It has no restart policy, so once stopped it stays stopped across reboots. After two weeks: `pm2 delete northernlights && pm2 save`, `podman rm music-postgres`, remove the database files and the checkout.

### 5.5 Rollback

Any failed check in 5.3, or a problem in the first two weeks:

```bash
cd /opt/aurora && podman-compose down             # volumes stay
podman start music-postgres
cd ~/NorthernLights && pm2 start northernlights
```

The old database is exactly as it was at `pm2 stop`. Changes made on the containers since then (plays, likes, new playlists) are lost unless they are exported from the bundle first and imported back: `podman-compose exec aurora node dist-server/scripts/db-export.js --label rollback`, copy it out of the volume, then from the checkout, with `northernlights` stopped in pm2, `npm run db:import -- <dump> --keep-secrets` (it keeps the replaced database as `musicdb_prev_<time>`).

## 6. After the move

- Updates: `./aurora-update <version>` in `/opt/aurora` (production_guide.md, "Updates"). It makes and checks a backup first, and goes back to the old image when the new one doesn't get ready.
- Exports, the daily ones included, land in the `aurora-data` volume under `backups/`; copy them off the host as well.
- `scripts/deploy-prod.sh` is retired for this host; say so at the top of the script and in the docs.
- Update the server platform issue and the M0 notes with section 7's results.

## 7. Record

**Inventory** (section 1):

| Item | Value |
|---|---|
| OS, kernel, CPUs, memory | Debian 13, kernel 6.12, 6 CPUs, 7.8 GiB; a VM on Proxmox |
| Podman / Docker / Compose versions; rootless? | Podman 5.4.2, rootless (the prod user, linger on); no Docker, no Compose tool yet (install `podman-compose` 1.3.0); `podman-restart.service --user` disabled |
| `music-postgres` image and restart policy | `docker.io/pgvector/pgvector:pg16`, restart policy `no` |
| PostgreSQL and pgvector versions; database size | PostgreSQL 16.13, pgvector 0.8.2, 1,551 MB |
| Library folders and their mounts | `/mnt/music/Artists`, `/mnt/music/Compilations`; `/mnt/music` is virtiofs (`music`) from the Proxmox host; folders 777/755, uid 1000, readable by others (no `keep-id` needed) |
| art-cache, logs, models, postgres-data sizes; free disk | 370 MB, 120 MB, 30 MB, `postgres-data` empty (the database is at `DB_DATA_DIR`); `backups` 2.6 GB; 38 GB free |
| `.env` setting names | `PORT`, `ALLOWED_ORIGINS`, `SERVER_URL`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_CONTAINER_NAME`, `DB_DATA_DIR`, `JAMBASE_API_KEY`, `TRUSTED_PROXY_MODE`, `CAST_RECEIVER_APP_ID`, `CAST_RECEIVER_ORIGIN`, `AURORA_DB_RECOVERY_TOKEN` (and a comment line missing its `#`); no `TZ`: the VM's zone is Europe/Copenhagen |
| Caddy: where, upstream | on another host, forwarding to the VM's port 3001 |
| Prod commit | `195cad5` (main, #291); pm2 process `northernlights`, no pm2 startup script |

**Rehearsal** (fill in again for the release image):

| Item | 2026-12-10, branch image |
|---|---|
| Test host | the LXC test host (Debian 13, unprivileged, on prod's Proxmox node), Podman 5.4 as root, podman-compose 1.3.0; music by read-only bind mount at `/mnt/music` (39,817 files, none unreadable) |
| Image | branch build `aurora:m2-5` (1.0.0-rc.7, built 2026-12-08) |
| Export | 336 MB, about 45 s on prod (`195cad5`, from `music-postgres`, prod kept running); 20 users, 35,397 tracks, 635 playlists |
| Copy | workstation → test host about a minute; export into the volume 2 s; cover cache (370 MB, 11,838 files) 2 s |
| Import | **109 s**, 64 tables verified, secrets rotated (2 Subsonic keys, 1 app key, Turnstile off); peak memory 450 MB; disk +2.2 GB |
| First start | ready in 25 s (models downloaded on first start) |
| Counts | users, tracks, features, style scores, moods, playlists, playlist tracks, loves, play stats, artists, albums, folders: identical. Genres 470 → 364 (startup purge, see section 4). One simulated feature row |
| Rescan | both folders: 0 added, 0 removed, 0 moved, 2 s; same track ids before and after |
| Playback | 3 tracks (FLAC and MP3 with non-ASCII paths, an ASCII FLAC): range request 206, HLS 200 with valid MPEG-TS segments |
| Pages | covers from the copied cache 7–19 ms; Hub 0.32 s, artist 0.16 s, album 0.02 s, playlists 0.14 s |
| Restart / reboot | restart ready in 23 s; host reboot: Aurora ready 18 s after boot, mount and data back |
| Log | MusicBrainz 503 ×11 (the copy's background enrichment, see section 3 step 7); one "pool after calling end" from a genre job cut off by SIGTERM (a shutdown-order bug in the app, not the move) |
| Estimated move downtime | export ≈ 1 min + copies < 1 min + import ≈ 2 min + start < 1 min ≈ **5 minutes**, plus the section 5.3 checks |

**Move**: date, image, downtime from `pm2 stop` to the checks passing, anything that differed from this runbook.

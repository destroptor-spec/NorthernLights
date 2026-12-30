# Database Export and Import

**Status:** built and in use: export from Settings → Database → Backups, a
daily scheduled export and the command line; import from the command line;
the update command (`norsona-update`) exports before every update. Browser
upload and path remapping are not built.

## Why

- **Move a server to a new host** without rescanning and re-analysing the
  library. On a large library the audio analysis (`track_features`) alone is
  hours of CPU.
- **Take backups at known points**, above all right before an update that
  changes the schema, so a bad migration can be undone.
- **Rehearse a schema change** against a real copy of a production database in
  a second container before it touches the real one.

An export is a consistent `pg_dump`, made while Norsona keeps running. Unlike a
copy of the Postgres data directory it isn't tied to one Postgres major version
or disk layout, and it needs no downtime. How to schedule, keep and copy them:
[production_guide.md § Backups](production_guide.md#backups).

## Facts that shape the design

- **Size:** most of the database is `track_features` and its pgvector HNSW
  index; indexes are rebuilt on restore rather than exported. For scale, a
  library of about 35,000 tracks has a database of about 1.2 GB and an export
  of about 340 MB, which imports in under two minutes
  ([production_guide.md § Moving to a new server](production_guide.md#moving-to-a-new-server)).
  An export is often too large to upload through a proxy (Cloudflare's free
  plan takes 100 MB per request), so import doesn't rely on a browser upload.
  Downloads are fine.
- **Restore time** is dominated by rebuilding the HNSW index on
  `track_features`, so import is a command-line step, never a request held
  open.
- **Nothing large is derived enough to skip.** The art cache lives outside the
  database and rebuilds itself; it is not exported.
- **The database may not be local.** In the container image it is external
  (`NORSONA_DB_MANAGED=external`, the Compose bundle's `db` service), and the
  image carries the PostgreSQL 16 client, so `pg_dump` and `pg_restore` run
  over the network. A development checkout runs them inside the
  `music-postgres` container Norsona manages when it is running, else uses the
  host's tools when installed. If neither is available, Norsona says so up
  front instead of failing halfway.
- **Track IDs come from file paths.** A new track's ID is `base64(path)`; a
  file that moves keeps its track's ID (move detection,
  `server/services/moveDetection.ts`), so IDs are not always `base64(path)`.
  Many tables reference `tracks.id`, none with `ON UPDATE CASCADE`, and API
  and Subsonic clients cache the IDs. **Import does not remap paths.** See
  [Library paths](#library-paths).
- **The dump contains secrets.** `system_settings` holds the JWT secret, API
  keys and the Turnstile keys. A migration needs them, because sessions and
  paired apps keep working. A test copy must not share them, or tokens would be
  valid on both servers.

## Export

**Where it runs:** one service, `server/services/databaseExport.service.ts`,
used by the admin routes (`/api/admin/db/exports`, see [API.md](API.md#database-exports)),
the daily schedule and a command line.

**What it does:**
- Runs `pg_dump --format=custom` of the whole database. `pg_dump` takes a
  consistent snapshot, so Norsona keeps running and the scanner may keep
  writing.
- Writes `norsona-<UTC timestamp>-<short commit>[-<label>].dump` into
  `DB_EXPORT_DIR` (`/data/backups` in the image, `backups/` in a checkout)
  next to a `.json` manifest:
  - format version;
  - app version and commit;
  - schema fingerprint (a hash of `information_schema` columns);
  - Postgres server version and pgvector version;
  - row count per table;
  - library roots (`directories.path`);
  - dump size and SHA-256;
  - since 1.0, four more fields (exports made before have none; older Auroras
    ignore them, so the format version stays 1):
    - `schema`: the migration ledger's newest migration and its floor
      (`database/migrations.ts`), or `null` for a database from before the
      ledger;
    - `analysis`: the feature, style score and mood score versions and the
      analysis model files (name and SHA-256) of the exporting build. An
      import onto a build with the same versions re-analyses nothing;
    - `libraryMounts`: for each library root, the mount it was on (mount
      point, file system type, read-only), never the mount's source;
    - `secrets`: which secrets the file carries, by name and count only
      (setting names, listeners with scrobbling tokens, rows of app and
      Subsonic keys, password hashes).
- Keeps the newest **10** exports (`DB_EXPORT_KEEP`) and, separately, the
  newest **7** scheduled ones (`DB_EXPORT_KEEP_SCHEDULED`), so daily exports
  never push out one made by hand or before an update. Older ones are deleted
  only after a new export has completed.

**Schedule:** daily by default, at 03:00 in the server's time zone (`TZ`),
set in Settings → Database (on or off, and the hour). The label is
`scheduled`. A run the server missed because it was down happens at the next
check (every ten minutes); a run that failed or never finished is tried again
an hour later. The last success and failure are kept in system settings
(`dbExportStatus`), and Settings shows a failure until an export succeeds.

**Admin surface (Settings → Database):**
- **Export now** runs in the background. No status text is shown while it
  runs; the button's spinner is the feedback, and text appears only on
  failure.
- A list of exports, each with size, time, schema fingerprint and Download.
- Delete.
- Who can use it: admins only (`requireAdmin`), through the existing admin
  rate limits.
- Download streams one `.tar` holding the manifest and then the dump
  (`server/services/exportBundle.ts`; plain ustar, no extra compression since
  the dump is compressed already). The import reads the `.tar` as it is. The
  download link carries a single-use ticket that expires after a minute, never
  a login token. The manifest is never served to non-admins.

**Command line:**
- In the image (from the folder with `compose.yaml`):
  `docker compose exec norsona node dist-server/scripts/db-export.js [--label before-upgrade]`
- In a checkout: `npm run db:export [-- --label before-upgrade]`
- `--verify <name>.dump` reads an existing export back against its manifest
  (size and SHA-256) without touching the database.
- Prints the export's name, size, schema fingerprint and a few row counts.
  Exits non-zero on any failure, so a script can refuse to go on without a
  fresh export.

## Import

Import is a command-line step, run on the target host with Norsona **stopped**.
In the image, from the folder with `compose.yaml`, with the file in the
`norsona-data` volume's `backups/` folder:

```bash
docker compose stop norsona
docker compose run --rm norsona node dist-server/scripts/db-import.js /data/backups/<export.tar|export.dump> --keep-secrets
docker compose up -d
```

In a checkout: `npm run db:import -- <export.tar|export.dump> [options]`.

| Option | Does |
| --- | --- |
| `--keep-secrets` | keep the original's secrets: a migration, logins and paired apps keep working |
| `--rotate-secrets` | give the copy its own identity: a test copy |
| `--target <db>` | the database to replace (default `DB_NAME`) |
| `--yes` | switch without asking once the import is verified |
| `--no-switch` | verify and leave the copy beside the current database |

Without `--keep-secrets` or `--rotate-secrets` the command asks (default
keep); without a terminal it refuses until one is given. Without a terminal it
also doesn't switch unless `--yes` is given (with `docker compose run`, add
`-T` after `run` in scripts).

A `.tar` from Download is unpacked into a private folder beside it (only its
`.json` and `.dump`; no other names, folders or links) and removed again
afterwards, so it briefly needs the dump's size once more in free space; a
`.dump` needs its `.json` beside it. A browser
upload may come later for small installs and LAN use, but it is not the
migration path.

**Steps:**
1. **Check the dump:** the manifest must be present, the SHA-256 must match,
   the format version must be supported, and the target Postgres must be at
   the same or a newer major version, with pgvector available.
2. **Library roots:** every `directories.path` in the manifest must exist and
   be readable on this host. If one is missing, the import stops before
   writing anything and explains how to make the path exist: mount or symlink
   the library at the same path. This keeps a scan from treating every track
   as deleted, which would cascade away playlists, loves and play stats.
3. **Restore into a new database**, never over the live one:
   `CREATE DATABASE <target>_import_<timestamp>`, then `pg_restore` into it,
   with progress reported per table and while indexes build.
4. **Verify** each table's row count and the schema fingerprint against the
   manifest. Before restoring, the import also refuses an export whose schema
   needs a newer Norsona (its `schema.floor` is above the migrations this build
   knows); a newer schema that older versions can still run is taken, with a
   note.
5. **With `--rotate-secrets`:** replace the JWT secret (signing out every
   session and token) and clear Turnstile keys and API keys that belong to the
   old host. With `--keep-secrets`, secrets are kept, which is what a
   migration wants.
6. **Switch**, after a confirmation prompt (or `--yes`):
   - rename the current database to `<target>_prev_<timestamp>`;
   - rename the imported one to `<target>`;
   - keep the previous database until it is deleted by hand.

   On a fresh host with an empty database this step simply replaces the empty
   one.
7. **Start Norsona.** Its schema migrations bring an older dump up to the
   current schema (a dump from before the ledger gets the baseline, which
   only adds what is missing).

**Rollback:** stop Norsona, rename `<target>_prev_<timestamp>` back, and start
it again.

## Library paths

Import requires the music at the same absolute paths on the new host.
Containers and bind mounts make that easy: the Compose bundle mounts the music
at the same path inside as on the host. A later version may remap paths;
since move detection updates a track's path in place and keeps its ID
(`moveTrackPaths`), a remap would not need to re-key tracks.

## A second container

There is no separate feature for this; it is the same import with a different
target. The import connects with Norsona's database settings (`DB_HOST`,
`DB_PORT`, `DB_USER`, `DB_NAME`), so:
- run it from a second Norsona instance (a second Compose bundle, or a checkout)
  whose settings point at its own database; or
- `--target` names another database on the same Postgres server.

It is used to rehearse a schema change against a copy of a production
database, and to test a migration before switching the real host.

## Before an update

`norsona-update` exports the database (label `pre-update`) and reads the export
back before it starts a new image, and prints the restore if a migration
leaves the old image unable to run
([production_guide.md § Updates](production_guide.md#updates)). A migration
that breaks older versions is rehearsed first on an import into a second
container.

## Delivery

1. **Export:** service, manifest, retention, schedule, command line, and admin
   list, download and delete in Settings → Database → Backups. Done.
2. **Import from the command line:** checks, library-root guard, restore into
   a new database, verification, secret rotation, and the confirmed switch.
   Done; rehearsed by restoring a production export onto a second host.
3. **Before updates:** the export and check in `norsona-update`. Done.
4. **Later:** browser upload for small installs; path remapping.

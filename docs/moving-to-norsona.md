# Moving a server from Aurora to Norsona

Aurora is called Norsona after 1.0.0. The image, the bundle's folder names, the database and the volumes have new names, so `./aurora-update` can't make this one step. You set Norsona up beside Aurora, copy the data over and switch. Aurora's volumes are only read, so you can go back until you delete them.

**What carries over:** accounts, playlists, likes, history, settings, the song analysis, sign-ins, app keys and Subsonic keys. Covers and models are copied too, so nothing is made again.

**You need:** free space of about twice the database plus the covers, and a few minutes in which Aurora is off. Use `podman compose` instead of `docker compose` if that's what you run.

## 1. Set up the new bundle

Unpack `norsona-compose-<version>.tar.gz` into a folder of its own, for example `~/norsona`, next to the old one (`~/aurora` below). Then:

```bash
cd ~/norsona
mkdir -m 700 secrets
head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > secrets/db_password
chmod 644 secrets/db_password
sed 's/^AURORA_/NORSONA_/; /^NORSONA_IMAGE=/d' ~/aurora/.env > .env
[ -f ~/aurora/aurora.env ] && sed 's/^AURORA_/NORSONA_/' ~/aurora/aurora.env > norsona.env && chmod 600 norsona.env
docker compose pull
```

`.env` keeps the address and `MUSIC_DIR` as they were. Music must stay at the same path. If you added music folders to the old `compose.yaml`, add the same lines to the new one.

## 2. Export from Aurora, then stop it

```bash
cd ~/aurora
docker compose exec -T aurora node dist-server/scripts/db-export.js --label norsona
docker compose stop aurora
```

The export prints its name, `aurora-<time>-<commit>-norsona.dump`. Use it as `EXPORT` below.

## 3. Copy the data

```bash
cd ~/norsona
EXPORT=aurora-<time>-<commit>-norsona
docker compose up -d db
until docker compose exec -T db pg_isready -q -h 127.0.0.1 -U norsona; do sleep 1; done
copy() { # from Aurora's folder $1 to the same one in Norsona, what the rest names
  dir=$1; shift
  (cd ~/aurora && docker compose run --rm -T --no-deps --entrypoint tar aurora -C "$dir" -cf - "$@") |
    docker compose run --rm -T --no-deps --user 0 --entrypoint sh norsona -c "tar -C $dir -xf - && chown -R 1000:1000 $dir"
}
copy /data backups/$EXPORT.dump backups/$EXPORT.json
copy /data art-cache
copy /models .
```

## 4. Import and start

```bash
docker compose run --rm -T --no-deps norsona node dist-server/scripts/db-import.js /data/backups/$EXPORT.dump --keep-secrets --yes
docker compose up -d
```

The import checks every table and every music folder, and refuses to go on if something is missing. Open Norsona at the same address. You should still be signed in, with the same library and playlists.

If a proxy sends visitors to Aurora by container name rather than by port, point it at the new one.

## Going back

```bash
cd ~/norsona && docker compose down
cd ~/aurora && docker compose up -d
```

Aurora is as it was at step 2. What was played or changed in Norsona since then stays in Norsona.

## Afterwards

- **The installed web app** can keep the old name and icon. Remove it from the home screen and install it again.
- **Updates** are `./norsona-update <version>` in the new folder.
- **Settings** in `norsona.env` start with `NORSONA_`. The server still reads the old names.
- **When you're sure**, `cd ~/aurora && docker compose down -v` deletes the old install **and its data**. There is no way back after that.

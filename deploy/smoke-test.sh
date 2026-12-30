#!/usr/bin/env bash
# Smoke test for a server image, run by the image workflow before anything is
# pushed (.github/workflows/image.yml) and usable by hand:
#
#   deploy/smoke-test.sh norsona:ci [expected-version]
#
# Boots deploy/compose.yaml with the image on fresh volumes and checks that
# /api/version reports the expected version, setup needs the code from the
# log, a scan analyses a generated track with the real models (not simulated),
# the track streams over HLS, and the container reports healthy. Everything is
# removed afterwards; on failure the logs are printed first.
#
# Env: COMPOSE (default "docker compose"), DOCKER (default docker; podman
#      works), SMOKE_PORT (default 3190),
#      SMOKE_TIMEOUT (seconds to wait for the analysis, default 600).
set -euo pipefail

IMAGE=${1:?usage: smoke-test.sh IMAGE [EXPECTED_VERSION]}
HERE=$(cd "$(dirname "$0")" && pwd)
EXPECTED=${2:-$(node -p "require('$HERE/../package.json').version")}
COMPOSE=${COMPOSE:-docker compose}
DOCKER=${DOCKER:-docker}
PORT=${SMOKE_PORT:-3190}
TIMEOUT=${SMOKE_TIMEOUT:-600}
URL="http://127.0.0.1:$PORT"
WORK=$(mktemp -d)
PROJECT="norsona-smoke-$$"
ADMIN='{"username":"smoke","password":"smoke-test-password"}'

dc() { $COMPOSE -p "$PROJECT" --project-directory "$WORK" -f "$WORK/compose.yaml" "$@"; }
sql() { dc exec -T db psql -U norsona -tAc "$1"; }
step() { echo "== $*"; }
fail() { echo "::error::smoke test: $*" >&2; exit 1; }

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "---- norsona log ----"; dc logs --no-color --tail 200 norsona 2>&1 || true
    echo "---- db log ----"; dc logs --no-color --tail 50 db 2>&1 || true
  fi
  dc down -v >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

step "bundle in $WORK, image $IMAGE, expecting $EXPECTED"
cp "$HERE/compose.yaml" "$WORK/compose.yaml"
mkdir -p "$WORK/music/Smøke Tést"
chmod 755 "$WORK/music" "$WORK/music/Smøke Tést"
mkdir -m 700 "$WORK/secrets"
head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > "$WORK/secrets/db_password"
chmod 644 "$WORK/secrets/db_password"
cat > "$WORK/.env" <<EOF
NORSONA_URL=$URL
NORSONA_PUBLISH=127.0.0.1:$PORT
MUSIC_DIR=$WORK/music
NORSONA_IMAGE=$IMAGE
EOF

# A 40 s track with a non-ASCII name, made by the image's own ffmpeg and
# written through stdout, so the file belongs to whoever runs this.
$DOCKER run --rm --entrypoint ffmpeg "$IMAGE" -loglevel error \
  -f lavfi -i "sine=frequency=440:duration=40" -f lavfi -i "anoisesrc=d=40:a=0.05" -filter_complex amix=inputs=2 \
  -metadata title="Smøke — don't stop" -metadata artist="Norsona Smoke" -metadata album="Smoke" \
  -c:a libmp3lame -b:a 128k -f mp3 pipe:1 > "$WORK/music/Smøke Tést/01 Smøke.mp3"
chmod 644 "$WORK/music/Smøke Tést/01 Smøke.mp3"
[ -s "$WORK/music/Smøke Tést/01 Smøke.mp3" ] || fail "could not make the test track"

step "start"
dc up -d
for _ in $(seq 90); do curl -sf "$URL/api/ready" >/dev/null && break; sleep 2; done
curl -sf "$URL/api/ready" >/dev/null || fail "/api/ready never answered 200"

step "version"
version=$(curl -sf "$URL/api/version" | jq -r .version)
[ "$version" = "$EXPECTED" ] || fail "/api/version says $version, expected $EXPECTED"
curl -sf "$URL/api/version" | jq -c '{version, commit, buildDate}'

step "setup needs the code from the log"
code=""
for _ in $(seq 30); do
  code=$(dc logs --no-color norsona 2>&1 | grep -oE '[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}' | tail -1 || true)
  [ -n "$code" ] && break; sleep 1
done
[ -n "$code" ] || fail "no setup code in the log"
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL/api/setup/complete" -H 'content-type: application/json' -H "Origin: $URL" -d "$ADMIN")
[ "$status" = 403 ] || fail "setup without the code answered $status, expected 403"
token=$(curl -sf -X POST "$URL/api/setup/complete" -H 'content-type: application/json' -H "Origin: $URL" \
  -d "$(jq -c --arg code "$code" '. + {setupCode: $code}' <<<"$ADMIN")" | jq -r .token)
[ -n "$token" ] && [ "$token" != null ] || fail "setup with the code gave no session"
auth=(-H "authorization: Bearer $token" -H "Origin: $URL" -H 'content-type: application/json')

step "scan and analyse"
curl -sf -X POST "$URL/api/library/add" "${auth[@]}" -d "$(jq -nc --arg p "$WORK/music" '{path: $p}')" >/dev/null || fail "could not add the music folder"
curl -sf -X POST "$URL/api/library/scan" "${auth[@]}" -d "$(jq -nc --arg p "$WORK/music" '{path: $p}')" -m 120 >/dev/null || fail "scan failed"
[ "$(sql 'select count(*) from tracks')" = 1 ] || fail "the scan found $(sql 'select count(*) from tracks') tracks, expected 1"
deadline=$((SECONDS + TIMEOUT))
until [ "$(sql 'select count(*) from track_features where acoustic_vector_8d is not null and not is_simulated')" = 1 ]; do
  [ "$(sql 'select count(*) from track_features where is_simulated')" = 0 ] || fail "analysis stored simulated features (no Essentia?)"
  [ $SECONDS -lt $deadline ] || fail "no analysis within ${TIMEOUT}s"
  sleep 5
done
echo "analysed: $(sql 'select count(*) from track_style_scores') style score row(s), $(sql 'select count(*) from track_moods') mood row(s)"
[ "$(sql 'select count(distinct track_id) from track_style_scores')" = 1 ] || fail "no style scores"

step "stream"
id=$(sql 'select id from tracks limit 1')
curl -sf "$URL/api/stream/$id/playlist.m3u8" -H "authorization: Bearer $token" >/dev/null || fail "no master playlist"
segments=0
for _ in $(seq 30); do
  segments=$(curl -s "$URL/api/stream/$id/media.m3u8?quality=128k&codec=aac" -H "authorization: Bearer $token" | grep -c EXTINF || true)
  [ "$segments" -gt 0 ] && break; sleep 1
done
[ "$segments" -gt 0 ] || fail "no HLS segments"
bytes=$(curl -sf -o /dev/null -w '%{size_download}' "$URL/api/stream/$id/segment000.ts?quality=128k&codec=aac" -H "authorization: Bearer $token") || fail "first segment failed"
echo "HLS: $segments segments, first $bytes bytes"

step "healthy"
container=$(dc ps -q norsona)
for _ in $(seq 60); do
  health=$($DOCKER inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || echo none)
  [ "$health" = healthy ] && break; sleep 2
done
[ "$health" = healthy ] || fail "container health is $health"

step "server log: models and library work"
dc logs --no-color norsona 2>&1 | grep -E '\[(Models|Scanner)\]' | grep -v 'Downloaded ' | tail -20 || true

step "ok: $IMAGE is $version, sets up, analyses, streams and is healthy"

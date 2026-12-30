#!/usr/bin/env bash
# Starts virtual phones without windows and waits until they are ready.
# Ctrl+C (or stopping this process) shuts them down. Nothing they store is kept.
#
#   android/harness/emulators.sh [count]     default 2, as emulator-5554, -5556…
set -euo pipefail
count=${1:-2}
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true; wait' EXIT
for ((i = 0; i < count; i++)); do
  port=$((5554 + 2 * i))
  # -gpu host: drawing in software crashed emulator 37.3 on the development machine.
  emulator -avd "${AURORA_AVD:-aurora}" -read-only -no-window -no-boot-anim -no-snapshot -gpu host -port "$port" >"${TMPDIR:-/tmp}/norsona-emulator-$port.log" 2>&1 &
  pids+=($!)
done
for ((i = 0; i < count; i++)); do
  serial="emulator-$((5554 + 2 * i))"
  for _ in $(seq 90); do
    [ "$(adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null || true)" = 1 ] && { echo "$serial ready"; continue 2; }
    sleep 1
  done
  echo "$serial did not start, see ${TMPDIR:-/tmp}/norsona-emulator-${serial#*-}.log" >&2
  exit 1
done
wait

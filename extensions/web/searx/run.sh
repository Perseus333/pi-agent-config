#!/usr/bin/env bash
set -euo pipefail
dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export SEARXNG_SETTINGS_PATH="${SEARXNG_SETTINGS_PATH:-$dir/settings.yml}"
parent=$PPID
"$dir/result/bin/searxng-run" &
child=$!
trap 'kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; exit 0' TERM INT
while kill -0 "$parent" 2>/dev/null && kill -0 "$child" 2>/dev/null; do
  sleep 0.5
done
kill "$child" 2>/dev/null || true
wait "$child" 2>/dev/null || true

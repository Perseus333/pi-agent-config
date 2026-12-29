#!/usr/bin/env bash
set -euo pipefail
dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
port=${1:-8888}
settings=$(mktemp)
child=""
cleanup() {
  rm -f "$settings"
  if [[ -n "$child" ]]; then
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 0' TERM INT
sed -e "s/^  port: .*/  port: $port/" \
    -e "s#^  base_url: .*#  base_url: \"http://127.0.0.1:$port/\"#" \
    "$dir/settings.yml" > "$settings"
export SEARXNG_SETTINGS_PATH="$settings"
parent=$PPID
"$dir/result/bin/searxng-run" &
child=$!
while kill -0 "$parent" 2>/dev/null && kill -0 "$child" 2>/dev/null; do
  sleep 0.5
done

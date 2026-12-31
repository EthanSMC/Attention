#!/bin/bash
set -euo pipefail
umask 077
mkdir -m700 /tmp/home /tmp/run
Xvfb :81 -nolisten tcp -screen 0 1366x860x24 -noreset -extension GLX >/tmp/display.log 2>&1 &
xs=$!
trap 'kill -TERM "$xs" 2>/dev/null || true' EXIT
for _ in $(seq 1 100); do
  if test -S /tmp/.X11-unix/X81; then break;fi
  sleep 0.05
done
if ! test -S /tmp/.X11-unix/X81; then
  echo 'display_unavailable' >&2
  head -4 /tmp/display.log >&2
  exit 1
fi
ulimit -c 0
if [[ $1 == smoke ]];then
  node /app/smoke.cjs
else
  node --max-old-space-size=235 /app/reader.cjs "$1"
fi

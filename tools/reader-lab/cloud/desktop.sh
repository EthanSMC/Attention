#!/bin/bash
# Inside a network namespace with lo only. Desktop exists for manual sign-in.
set -euo pipefail
umask 077
export PYTHONPATH=/opt/view/lib/python3/dist-packages
export PYTHONDONTWRITEBYTECODE=1
socket=/private-view/screen.sock
test ! -e "$socket"
x11vnc -display "$DISPLAY" -listen 127.0.0.1 -localhost -noipv6 -rfbport 5918 \
    -forever -noshared -nosel -noprimary -noclipboard -nosetclipboard -nolookup \
    -nopw -noxdamage -quiet >/tmp/vnc.log 2>&1 &
vnc=$!
python3 -B /opt/view/bin/websockify --web /opt/view/share/novnc --unix-listen="$socket" \
    --unix-listen-mode=600 127.0.0.1:5918 >/tmp/desk.log 2>&1 &
web=$!
cleanup_view(){
  for p in "$web" "$vnc";do kill -TERM "$p" 2>/dev/null || true;done
  if test -S "$socket";then unlink "$socket";fi
}
trap 'cleanup_view' EXIT
trap 'exit 0' TERM INT
for _ in $(seq 1 60);do
  if test -S "$socket" && kill -0 "$vnc" "$web" 2>/dev/null;then break;fi
  sleep .1
done
if ! test -S "$socket";then echo "viewer_unavailable";exit 1;fi
kill -0 "$vnc" "$web"
echo "viewer_ready"
wait -n "$web" "$vnc"

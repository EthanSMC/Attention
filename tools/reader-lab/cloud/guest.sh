#!/bin/bash
# No superuser, host network, host home, production volumes or Docker socket.
set -euo pipefail
umask 077
base=$(cd -- "$(dirname -- "$0")" && pwd -P)
r="$base/runtime/usr"
[[ $(id -u) != 0 && $(stat -c '%u:%a' "$base") == "$(id -u):700" ]]
[[ $1 == smoke || $1 == session || $1 == authorize || $1 == public || $1 == rehearsal || $1 == seed-test || $1 == recover-test || $1 == batch-test || $1 == production || $1 == card-test ]]
profile="$base/private-browser"
if [[ $1 == production ]];then
  [[ -e "$base/production.enabled" && -f "$base/production.enabled" ]]
  profile="$(dirname "$base")/private-browser"
fi
if [[ $1 == *-test || $1 == rehearsal ]];then profile="$base/demo/synthetic-browser";fi
if [[ $1 != smoke && $1 != public ]];then
  [[ -d "$profile" && ! -L "$profile" && $(stat -c '%u:%a' "$profile") == "$(id -u):700" ]]
fi
opts=(
  --unshare-all --die-with-parent --new-session --cap-drop ALL --clearenv
  --ro-bind /usr/lib /usr/lib --ro-bind /usr/lib64 /usr/lib64 --ro-bind /usr/bin /usr/bin
  --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64
  --proc /proc --dev /dev --tmpfs /tmp --tmpfs /dev/shm
  --ro-bind /etc/fonts /etc/fonts --ro-bind /etc/ssl/certs /etc/ssl/certs
  --ro-bind /etc/localtime /etc/localtime
  --ro-bind "$base/conf/passwd" /etc/passwd --ro-bind "$base/conf/group" /etc/group
  --ro-bind "$base/conf/hosts" /etc/hosts --ro-bind "$base/conf/nsswitch" /etc/nsswitch.conf
  --ro-bind "$r" /opt/browser --ro-bind "$r/share/nodejs" /usr/share/nodejs
  --ro-bind "$r/share/fonts" /usr/share/fonts --ro-bind /usr/share/fonts /usr/local/share/fonts
  --ro-bind "$base/app" /app --ro-bind "$base/bridge" /relay
  --chdir /app
  --setenv LD_LIBRARY_PATH /opt/browser/lib/x86_64-linux-gnu
  --setenv HOME /tmp/home --setenv TMPDIR /tmp --setenv PATH /opt/browser/bin:/usr/bin:/bin
  --setenv XDG_RUNTIME_DIR /tmp/run --setenv LANG C.UTF-8 --setenv DISPLAY :81
  --setenv NODE_ENV production --setenv NODE_PATH /app/node_modules:/usr/share/nodejs
  --setenv PLAYWRIGHT_BROWSERS_PATH /tmp/none
)
for tree in X11 ca-certificates zoneinfo glib-2.0 mime; do
  if [[ -d /usr/share/$tree ]]; then opts+=(--ro-bind "/usr/share/$tree" "/usr/share/$tree");fi
done
case "$1" in
  authorize)
    opts+=(--ro-bind "$base/view-tools/usr" /opt/view --bind "$base/display" /private-view --bind "$profile" /session)
    ;;
  seed-test) opts+=(--bind "$profile" /session) ;;
  recover-test|rehearsal|session|production|card-test)
    # Chromium sees a regular writable user-data directory. Browser writes
    # from a reading job disappear with the mount, never into the base.
    opts+=(--overlay-src "$profile" --tmp-overlay /session)
    ;;
esac
exec "$r/bin/bwrap" "${opts[@]}" -- /bin/bash /app/start.sh "$1"

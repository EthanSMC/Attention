#!/bin/bash
# Independent VM process. No browser, relay, login state, source file or host socket.
set -euo pipefail
base=$(cd -- "$(dirname -- "$0")" && pwd -P)
r="$base/runtime/usr"
[[ $(id -u) != 0 && $(stat -c '%u:%a' "$base") == "$(id -u):700" ]]
exec "$r/bin/bwrap" --unshare-all --die-with-parent --new-session --cap-drop ALL --clearenv \
  --ro-bind /usr/lib /usr/lib --ro-bind /usr/lib64 /usr/lib64 --ro-bind "$r/bin/node" /usr/bin/node \
  --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev --tmpfs /tmp \
  --ro-bind "$r/lib/x86_64-linux-gnu" /opt/lib --ro-bind "$r/share/nodejs" /usr/share/nodejs \
  --ro-bind "$base/frozen/decide.cjs" /worker.cjs --setenv LD_LIBRARY_PATH /opt/lib --setenv HOME /tmp \
  --setenv NODE_PATH /usr/share/nodejs -- /usr/bin/node --max-old-space-size=164 /worker.cjs

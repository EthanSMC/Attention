#!/bin/bash
# Build a private runtime using the host's signed Debian repositories.
# Never run this as root. Do not modify /etc or install system packages.
set -euo pipefail
umask 077
base=$(pwd -P)
[[ $(id -u) != 0 && $(stat -c '%u:%a' "$base") == "$(id -u):700" ]]
[[ $(dpkg --print-architecture) == amd64 ]]
[[ -f /usr/share/keyrings/debian-archive-keyring.gpg ]]
[[ ! -e runtime && ! -e view-tools && ! -e private-browser ]]
mkdir -m700 runtime view-tools app demo conf work bridge display
mkdir -m700 demo/synthetic-browser
pkg=$(mktemp -d "$base/.build.XXXXXXXX")
mkdir -p "$pkg/lists/partial" "$pkg/downloads/partial" "$pkg/cache" "$pkg/empty" "$pkg/desktop"
cd "$pkg"
cat > sources.list <<'EOF'
deb [arch=amd64 signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://mirrors.cloud.aliyuncs.com/debian trixie main
deb [arch=amd64 signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://mirrors.cloud.aliyuncs.com/debian-security trixie-security main
EOF
cat > cfg <<EOF
Dir::Etc::Parts "$pkg/empty";
Dir::Etc::Main "-";
Dir::Etc::SourceList "$pkg/sources.list";
Dir::Etc::SourceParts "$pkg/empty";
Dir::State::lists "$pkg/lists";
Dir::Cache "$pkg/cache";
Dir::Cache::archives "$pkg/downloads";
Dir::Log "$pkg";
Dir::State::extended_states "$pkg/extended_states";
Acquire::Languages "none";
Acquire::Check-Valid-Until "true";
APT::Get::AllowUnauthenticated "false";
APT::Install-Recommends "false";
EOF
export APT_CONFIG="$pkg/cfg"
apt-get -qq -o APT::Update::Error-Mode=any update
apt-get --no-install-recommends -s install chromium bubblewrap nodejs xvfb x11vnc fonts-noto-cjk > plan
mapfile -t deps < <(awk '/^Inst /{print $2}' plan)
cd downloads
apt-get -qq download "${deps[@]}" chromium chromium-common bubblewrap nodejs xvfb x11vnc fonts-noto-cjk
for file in *.deb;do dpkg-deb -x "$file" "$base/runtime";done
cd ../desktop
apt-get -qq download novnc websockify python3-websockify
for file in *.deb;do dpkg-deb -x "$file" "$base/view-tools";done
cd "$pkg"
sha256sum downloads/*.deb desktop/*.deb > "$base/conf/packages.sha256"
cd "$base"
printf 'reader:x:%s:%s:Reader:/tmp/home:/bin/false\n' "$(id -u)" "$(id -g)" >conf/passwd
printf 'reader:x:%s:\n' "$(id -g)" >conf/group
printf '127.0.0.1 localhost\n::1 localhost\n' >conf/hosts
printf 'passwd: files\ngroup: files\nhosts: files\n' >conf/nsswitch
[[ "$pkg" == "$base"/.build.* && -d "$pkg" && ! -L "$pkg" ]]
python3 -B - "$pkg" <<'PY'
from pathlib import Path
import shutil,sys
p=Path(sys.argv[1])
if p.parent!=Path.cwd() or not p.name.startswith(".build.") or p.is_symlink():raise ValueError()
shutil.rmtree(p)
PY
echo runtime_ready

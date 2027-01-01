#!/bin/bash
# Bounded installer for the existing, verified production cards release.
# No service restarts, setup of roles, network changes or changes to SSH.
set -eEuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
cd /
sum=@PAYLOAD@
cards=@CARDS@
id=$(printf %.16s "$sum")
[[ "$EUID" = 0 && "$sum" =~ ^[0-9a-f]{64}$ && "$cards" =~ ^[0-9a-f]{16}$ ]]
test "$(cat /var/lib/attention-production/current-cards)" = "$cards"
owner=$(systemctl show --value -p User attention-owner.service)
[[ "$owner" =~ ^[a-z_][a-z0-9_-]{0,30}$ && "$owner" != root && "$(id -u "$owner")" != 0 ]]
src=/var/tmp/attention-wx-intake-$id
dest=/opt/attention-production/cards/$cards/maintenance
result=/run/attention-release/wx-intake-$id
install -d -m0700 "$dest"
install -g "$(id -gn "$owner")" -m0640 /dev/null "$result"
mark(){ printf '{"stage":"%s"}\n' "$1" >"$result"; }
trap 'cat "$result" | head -c 455' EXIT
mark checking_archive
if [[ ! -e "$dest/$id" ]];then
  staging=$(mktemp -d "$dest/.review-XXXXXXXX")
  setpriv --reuid="$owner" --regid="$(id -gn "$owner")" --clear-groups --no-new-privs --reset-env -- \
     head -c 131072 "$src/payload.tar" >"$staging/payload.tar"
  printf '%s  %s\n' "$sum" "$staging/payload.tar"|sha256sum --check --status -
  cd "$staging"
  python3 -I -B - <<'PY'
from pathlib import Path
import tarfile
with tarfile.open("payload.tar","r:") as ar:
    members=ar.getmembers()
    if sorted(t.name for t in members)!=sorted(["build.py","control.py","gate.json","target.json","install-gate.sql","rollback-gate.sql"]):
        raise ValueError("unexpected files")
    for t in members:
        if not t.isfile() or not 0<t.size<50000:raise ValueError("bad file")
        with Path(t.name).open("xb") as f:f.write(ar.extractfile(t).read())
PY
  cd "$dest"
  mv -T "$staging" "$dest/$id"
fi
cd "$dest/$id"
test "$(stat -c '%u:%a' .)" = 0:700
printf '%s  %s\n' "$sum" payload.tar|sha256sum --check --status -
mark preflight
admin(){ /usr/bin/python3 -E -B -s "$PWD/control.py" "$@" >/dev/null; }
admin install
if ! admin @VERIFY@;then
  if grep -q '"reason":"skip_busy"' "$result";then
    mark smoke_not_attempted_busy
  else
    if admin rollback;then mark restored_prior_version;else mark check_rollback;fi
  fi
  exit 4
fi

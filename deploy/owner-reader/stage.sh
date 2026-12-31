#!/bin/bash
# Substitute only the SHA-256 checked artifact and the release id. The cloud
# console receives no database settings, source links or authenticated state.
set -eEuo pipefail
umask 077

reader_user=${ATTENTION_READER_USER:?set the dedicated unprivileged account}
[[ "$reader_user" =~ ^[a-z_][a-z0-9_-]{0,30}$ && "$reader_user" != root ]]
[[ "$(id -u "$reader_user")" != 0 && "$(id -gn "$reader_user")" == "$reader_user" ]]
browser_id=${ATTENTION_BROWSER_ID:?set the isolated browser directory ID}
[[ "$browser_id" =~ ^[0-9a-f]{16}$ ]]
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
id=@RELEASE@
sum=@ARTIFACT@
src=/var/tmp/attention-card-$id
dst=/opt/attention-production/cards/$id
[[ $EUID == 0 && $id =~ ^[0-9a-f]{16}$ && $sum =~ ^[0-9a-f]{64}$ ]]
cd /
[[ -d /opt/attention-production && ! -L /opt/attention-production ]]
stage=/run/attention-release/$id-cards
install -d -m 0755 /run/attention-release
install -m 0640 -g "$reader_user" /dev/null "$stage"
printf 'verifying_upload\n' > "$stage"
install -d -m 0700 /opt/attention-production/cards
scratch=$(mktemp -d /opt/attention-production/cards/.upload-XXXXXXXX)
cleanup() { rm -rf -- "$scratch"; }
trap cleanup EXIT
copy_user() { setpriv --reuid="$reader_user" --regid="$reader_user" --clear-groups --no-new-privs --reset-env -- /usr/bin/cat "$1"; }
copy_user "$src/src/release.tgz" >"$scratch/payload"
printf '%s  %s\n' "$sum" "$scratch/payload" | sha256sum --status --check -
mkdir -m700 "$scratch/current"
cd "$scratch/current"
tar --no-same-owner -xzf "$scratch/payload"
copy_user "$src/packages/python3-psycopg2_2.9.10-1+b1_amd64.deb" > driver.deb
printf '%s  %s\n' 4c4447ca5383ec8c1b26b3bae64ef28f31714fe06d0f70daf31ee187f779be23 driver.deb|sha256sum --status --check -
printf '%s\n' "$sum" > artifact.sha256
if [[ -d "$dst" ]];then
  [[ -f "$dst/artifact.sha256" && $(cat "$dst/artifact.sha256") == "$sum" ]]
else
  mv "$scratch/current" "$dst"
fi
cd "$dst"
rc=0
/bin/bash "$dst/promote.sh" activate || rc=$?
head -c 94 "$stage"
exit "$rc"

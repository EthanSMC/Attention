#!/bin/bash
# One administrator-invoked replay on the existing Attention host.
# Substitute only values from the locally verified manifest.
set -euo pipefail
umask 077
ID='@ID@'
ARCHIVE='@ARCHIVE@'
WORKER='@WORKER@'
MATRIX='@MATRIX@'
EXPECTED='@EXPECTED@'
[[ $EUID == 0 && "$ID" =~ ^[a-f0-9]{16}$ ]]
for h in "$ARCHIVE" "$WORKER" "$MATRIX" "$EXPECTED"; do [[ "$h" =~ ^[a-f0-9]{64}$ ]]; done
cd /opt/attention-production/experiments
[[ $(cat /var/lib/attention-production/current-reader) == 9dffe2894afb00f4 ]]
[[ $(docker inspect -f '{{.State.Health.Status}}' attention-production-fetcher-1) == healthy ]]
[[ $(awk '/MemAvailable/ {print $2}' /proc/meminfo) -ge 1048576 ]]
[[ ! -e "$ID" && ! -L "$ID" ]]
tmp=$(mktemp -d .proof.XXXXXXXX)
src="/var/tmp/attention-evaluation-$ID/bundle.tar.gz"
test -f "$src" && test ! -L "$src"
[[ $(stat -c %s "$src") -lt 3000000 ]]
cp -- "$src" "$tmp/transfer"
(
 cd "$tmp"
 printf '%s  transfer\n' "$ARCHIVE" | sha256sum -c - >/dev/null
 python3 -B - <<'PY'
import pathlib,tarfile
with tarfile.open("transfer","r:gz") as t:
    entries=t.getmembers()
    assert sorted(m.name for m in entries)==["matrix.json","worker.cjs"]
    for item in entries:
        assert item.isreg() and 0<item.size<3000000
        with pathlib.Path(item.name).open("xb") as out:
            out.write(t.extractfile(item).read())
PY
 printf '%s  worker.cjs\n%s  matrix.json\n' "$WORKER" "$MATRIX" | sha256sum -c - >/dev/null
 chmod 0444 worker.cjs
 rm -- transfer
 for pass in 1 2;do
   timeout --kill-after=7s 240s docker run --rm -i --pull never --network none --read-only \
     --pids-limit 48 --security-opt no-new-privileges:true --cap-drop ALL --cpus 0.6 \
     --memory 320m --memory-swap 320m --user 1000:1000 \
     --tmpfs /tmp:rw,noexec,nosuid,nodev,size=4m -v "$PWD/worker.cjs:/opt/worker.cjs:ro" \
     --entrypoint node attention-production-fetcher:9dffe2894afb00f4 \
     --max-old-space-size=192 /opt/worker.cjs <matrix.json >"output-$pass.json"
   printf '%s  output-%s.json\n' "$EXPECTED" "$pass" | sha256sum -c - >/dev/null
 done
 cmp output-1.json output-2.json
)
[[ $(cat /var/lib/attention-production/current-reader) == 9dffe2894afb00f4 ]]
[[ $(docker inspect -f '{{.State.Health.Status}}' attention-production-fetcher-1) == healthy ]]
curl -qsSf --noproxy '*' --max-time 8 --resolve attention.noveltystudio.cn:443:127.0.0.1 https://attention.noveltystudio.cn/api/health >/dev/null
mv -T -- "$tmp" "$ID"
printf '{"id":"%s","digest":"%s","runs":2,"sample":"synthetic","reader":"9dffe2894afb00f4","health":"ok","active":false}\n' "$ID" "$EXPECTED" > "$ID/proof.json"
install -m0640 -g "$(id -g -- "${ATTENTION_READER_USER:?set the unprivileged account}")" "$ID/proof.json" "/run/attention-release/$ID-offline-proof.json"
cat "$ID/proof.json"

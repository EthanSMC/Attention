#!/bin/bash
# Private, disposable PG17 cluster and a separate isolated test client.
# No service credentials, live configuration, browser or external listener.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir=$PWD
root=$(cd ../../.. && pwd -P)
work=$(mktemp -d)
key=$(python3 -I -B -c 'import secrets; print(secrets.token_hex(8))')
db=attention-gate-test-$key
peer=attention-gate-peer-$key
declare -a created=()
cleanup(){
  local container
  for container in "$peer" "$db";do
    if [[ -s "$work/$container.id" ]] &&
       [[ "$(docker inspect -f '{{.Id}}' "$container" 2>/dev/null || :)" == "$(cat "$work/$container.id")" ]];then
      docker stop -t 4 "$container" >/dev/null || :
    fi
  done
  python3 -I -B - "$work" <<'PY'
import pathlib,shutil,sys,os
p=pathlib.Path(sys.argv[1])
if p.is_dir() and not p.is_symlink() and p.stat().st_uid==os.getuid() and (p/'intake-test').is_file():
    shutil.rmtree(p)
PY
}
touch "$work/intake-test"
trap cleanup EXIT
python3 -B build.py "$work/sql"
arch=$(docker image inspect python:3.12-slim -f '{{.Architecture}}')
case "$arch" in
  arm64) platform=aarch64-manylinux_2_28 ;;
  amd64) platform=x86_64-manylinux_2_28 ;;
  *) exit 2;;
esac
uv pip install --target "$work/driver" --only-binary :all: --python-version 3.12 \
  --python-platform "$platform" psycopg2-binary==2.9.10
docker run --rm --pull=never -d --network none --name "$db" --tmpfs /var/lib/postgresql/data \
  --memory 440m --cpus 1.5 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.6-bookworm \
  -c listen_addresses=127.0.0.1 >"$work/$db.id"
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$db")" = none
for n in $(seq 1 60);do
  if docker exec "$db" pg_isready -q -h 127.0.0.1 -U postgres;then break;fi
  sleep 0.4
done
dbq(){ docker exec -i "$db" psql -XqAt -vON_ERROR_STOP=1 -U postgres -d postgres; }
python3 -I -B - "$root" <<'PY' | dbq >/dev/null
from pathlib import Path
import sys
root=Path(sys.argv[1])
migrations=sorted(f for f in (root/'packages/db/drizzle').glob('[0-9]*.sql')
                  if " " not in f.name and int(f.name[:4])<=38)
assert len(migrations)==39 and migrations[-1].name=='0038_source_read_coordination.sql'
for path in migrations:print(path.read_text())
print("BEGIN;")
print((root/'deploy/owner-reader/install.sql').read_text())
print("COMMIT;")
PY
python3 -B test_control.py "$db" "$work/sql"
dbq < ../test.sql |tail -1
dbq < test.sql |tail -1
docker run --rm --pull=never -d --name "$peer" --network="container:$db" -e PYTHONPATH=/app/lib \
  -e CREDENTIALS_DIRECTORY=/tmp/test -w /app --memory=280m --cpus=1 --pids-limit 48 \
  python:3.12-slim tail -f /dev/null >"$work/$peer.id"
docker cp "$work/driver" "$peer:/app/lib"
docker cp "$work/sql" "$peer:/app/sql"
for f in ../worker.py ../device.py test_protocol.py;do docker cp "$f" "$peer:/app/$(basename "$f")";done
docker exec "$peer" sh -ec 'mkdir -m700 /tmp/test /run/attention-owner
echo 127.0.0.1 >/run/attention-owner/db-address
echo "{\"database\":\"postgres\",\"password\":\"synthetic\"}" >/tmp/test/reader
touch /app/test-environment
chown -R nobody:nogroup /app /tmp/test /run/attention-owner'
docker exec --user nobody "$peer" python3 -B -u /app/test_protocol.py

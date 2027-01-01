#!/bin/bash
# Versioned reader-only upgrade from the first production site. Keep the
# original volume and the business database intact for instant fallback.
set -eEuo pipefail
umask 077
[[ $EUID == 0 && $# == 1 ]] || exit 2
cd "$(dirname "$0")"
dir=$PWD
op=$1
case "$op" in prepare|activate|verify|rollback) ;; *) exit 2;; esac
id=$(python3 -B verify.py)
[[ "$dir" == "/opt/attention-production/readers/$id" ]] || exit 3
parent=e60cd8f248b6937f
prod=/var/lib/attention-production
base="/opt/attention-production/releases/$parent"
env_file=/etc/attention-staging/compose.env
export HL_RELEASE=$parent HL_READER_RELEASE=$id HL_SECRET_DIRECTORY=/etc/attention-production/hl
export ATTENTION_DATABASE_NETWORK=attention-staging_database
orig=attention-production-reader-v1
volume="attention-production-reader-$id"
image="attention-production-fetcher:$id"
service=attention-production
exec 9>/var/lib/attention-staging/operation.lock
flock -n 9 || exit 4
mkdir -p /run/attention-release
chmod 755 /run/attention-release
progress="/run/attention-release/$id-$op"
exec >>"$prod/$id-$op.log" 2>&1
status() {
  step=$1
  printf '%s\n' "$step" >"$progress"
  chmod 644 "$progress"
  printf '%s %s\n' "$(date -Is)" "$step"
}
old_file="$base/deploy/production/compose.yaml"
old() { docker compose -p "$service" --env-file "$env_file" -f "$old_file" "$@"; }
new() { docker compose -p "$service" --env-file "$env_file" -f "$old_file" -f "$dir/compose.yaml" "$@"; }
running() { [[ $(docker inspect -f '{{.State.Running}}' "$1") == true ]]; }
mount_of() { docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/attention-hl"}}{{.Name}}{{end}}{{end}}' "$service-$1-1"; }
check_workers() {
  running "$service-worker-1" &&
    [[ "$(docker inspect -f '{{.State.Running}}' attention-staging-worker-1)" == false ]] &&
    [[ "$(docker inspect -f '{{.Id}}' "$service-worker-1")" == "$worker_id" ]]
}
site() { python3 -B "$base/deploy/production/check.py" https; }
verify() {
  check_workers
  site
  [[ "$(mount_of fetcher)" == "$volume" && "$(mount_of learner)" == "$volume" ]]
  [[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$service-learner-1") == none ]]
  [[ -z $(docker port "$service-writer-1") && -z $(docker port "$service-fetcher-1") ]]
  [[ $(docker inspect -f '{{len .NetworkSettings.Networks}}' "$service-writer-1") == 1 ]]
  new exec -T fetcher node --input-type=module - <smoke.mjs
  new exec -T learner node /app/hl.cjs agent-status | python3 -c '
import sys,json
d=json.load(sys.stdin)
g=d["gateway"]
if g is None or g["model"]!="deepseek-flash" or len(d["lanes"])!=3:raise SystemExit(1)
print("DeepSeek gateway", "configured" if g["configured"] else "waiting_for_key", "calls",g["used"])
'
}
switched=0
restore() {
  status restoring
  new stop -t 30 learner writer &&
    old up -d --no-deps --wait --wait-timeout 120 fetcher learner &&
    [[ "$(mount_of fetcher)" == "$orig" && "$(mount_of learner)" == "$orig" ]] &&
    old exec -T fetcher node --input-type=module - <"$base/deploy/production/check-hl.mjs" &&
    check_workers && site &&
    printf '%s\n' "$parent" >"$prod/current-reader" && status rolled_back
}
fail() {
  local rc=$?
  trap - ERR
  status "failed_$step"
  if ((switched)); then set +e; restore || status rollback_needs_attention; fi
  exit "$rc"
}
trap fail ERR
status preflight
[[ $(cat "$prod/current") == "$parent" && $(python3 -B "$base/deploy/production/check.py" manifest) == "$parent" ]]
[[ -f "$env_file" && "$(stat -c %u:%a "$env_file")" == 0:600 ]]
worker_id=$(docker inspect -f '{{.Id}}' "$service-worker-1")
check_workers
old_db_net=$(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}}{{end}}' attention-staging-postgres-1)
[[ $old_db_net =~ ^attention-staging[_-]database$ ]]
export ATTENTION_DATABASE_NETWORK="$old_db_net"
new config --quiet
if [[ $op == rollback ]]; then
  [[ $(cat "$prod/current-reader") == "$id" ]]
  trap - ERR
  restore || { status rollback_needs_attention; exit 5; }
  exit 0
fi
if [[ $op == verify ]]; then
  [[ $(cat "$prod/current-reader") == "$id" ]]
  verify
  status verified
  exit 0
fi
[[ ! -e "$prod/current-reader" || $(cat "$prod/current-reader") == "$parent" ]]
[[ "$(mount_of fetcher)" == "$orig" && "$(mount_of learner)" == "$orig" ]]
[[ $(docker inspect -f '{{.Config.Image}}' "$service-fetcher-1") == "attention-production-fetcher:$parent" ]]
[[ "$(df -Pk /var/lib/docker | awk 'NR==2{print $4}')" -ge 3145728 ]]
[[ "$(awk '/MemAvailable/ {print $2}' /proc/meminfo)" -ge 1572864 ]]
site
if [[ $op == prepare ]]; then
  status building_reader
  docker build --pull=false --network none -t "$image" image
  status checking_image
  docker run --rm --read-only --network none --memory 240m -e ATTENTION_HL_DB=:memory: "$image" node /app/hl.cjs status >/dev/null
  if [[ ! -d /etc/attention-production ]]; then install -d -m 0700 /etc/attention-production; fi
  if [[ ! -d "$HL_SECRET_DIRECTORY" ]]; then install -d -o 0 -g 1000 -m 0750 "$HL_SECRET_DIRECTORY"; fi
  [[ ! -L "$HL_SECRET_DIRECTORY" && $(stat -c %u:%g:%a "$HL_SECRET_DIRECTORY") == 0:1000:750 ]]
  status starting_gateway
  new up -d --no-deps --wait --wait-timeout 100 writer
  new exec -T writer node /app/hl.cjs gateway-health
  docker run --rm --network none --read-only -v attention-production-hl-socket:/var/run/attention-writer:ro "$image" node /app/hl.cjs gateway-health
  docker image inspect -f '{{.Id}}' "$image" >"$prod/$id-reader-prepared"
  status prepared
  exit
fi
[[ $(cat "$prod/$id-reader-prepared") == "$(docker image inspect -f '{{.Id}}' "$image")" ]]
running "$service-writer-1"
new exec -T writer node /app/hl.cjs gateway-health
if docker volume inspect "$volume" >/dev/null 2>&1; then status target_volume_already_exists; exit 6; fi
status preparing_volume
docker volume create --label com.attention.environment=production "$volume" >/dev/null
status stopping_old_reader
switched=1
old stop -t 30 learner fetcher
status snapshot
docker run --rm --read-only --network none --memory 192m -i \
  -v "$orig":/previous:ro -v "$volume":/var/lib/attention-hl "$image" node --input-type=module - <<'JS'
import { copyFileSync, constants, existsSync, chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const dest = "/var/lib/attention-hl/reader.db";
for (const ext of ["", "-wal"]) {
  const source = "/previous/reader.db" + ext;
  if (!ext || existsSync(source)) {
    copyFileSync(source, dest + ext, constants.COPYFILE_EXCL);
    chmodSync(dest + ext, 0o600);
  }
}
const db = new DatabaseSync(dest);
if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
    db.prepare("SELECT COUNT(*) AS n FROM lanes").get().n !== 3) throw Error("bad snapshot");
db.close();
JS
status activating_reader
new up -d --no-deps --wait --wait-timeout 120 fetcher learner
status verifying_reader
verify
printf '%s\n' "$id" >"$prod/current-reader"
switched=0
status activated

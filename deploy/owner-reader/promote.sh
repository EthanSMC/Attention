#!/bin/bash
# Apply only the versioned card overlay and its isolated listener.
set -eEuo pipefail
umask 077

reader_user=${ATTENTION_READER_USER:?set the dedicated unprivileged account}
[[ "$reader_user" =~ ^[a-z_][a-z0-9_-]{0,30}$ && "$reader_user" != root ]]
[[ "$(id -u "$reader_user")" != 0 && "$(id -gn "$reader_user")" == "$reader_user" ]]
browser_id=${ATTENTION_BROWSER_ID:?set the isolated browser directory ID}
[[ "$browser_id" =~ ^[0-9a-f]{16}$ ]]
[[ $EUID == 0 && $# == 1 ]]
cd "$(dirname "$0")"
root=$PWD
id=$(basename "$PWD")
[[ $id =~ ^[0-9a-f]{16}$ && "$root" == "/opt/attention-production/cards/$id" ]]
[[ "$(stat -c %u:%a "$root")" == "0:700" ]]
action=$1
case "$action" in activate|verify|rollback) ;; *) exit 2;; esac
prod=/var/lib/attention-production
parent=e60cd8f248b6937f
reader=9dffe2894afb00f4
site=attention-production
pg=attention-staging-postgres-1
unit=attention-owner.service
browser=attention-owner-browser.socket
runner=attention-owner-browser@.service
env_file=/etc/attention-staging/compose.env
image="attention-production-web:owner-$id"
base="/opt/attention-production/releases/$parent"
old="$base/deploy/production/compose.yaml"
hl="/opt/attention-production/readers/$reader/compose.yaml"
app=/opt/attention-owner-reader
engine=$app/$id
private="/home/$reader_user/.local/state/attention/$browser_id"
live=$private/live-$id
stage=/run/attention-release/$id-cards
stamp=$prod/cards-$id
canary=attention-card-check-$id
export OWNER_RELEASE=$id HL_RELEASE=$parent HL_READER_RELEASE=$reader
export HL_SECRET_DIRECTORY=/etc/attention-production/hl ATTENTION_DATABASE_NETWORK=attention-staging_database
exec 9>/var/lib/attention-staging/operation.lock
flock -n 9 || { echo busy; exit 3; }
install -d -m 0755 /run/attention-release
install -m 0640 -g "$reader_user" /dev/null "$stage"
exec >>"$stamp.log" 2>&1
status() {
  step=$1
  printf '%s\n' "$step" >"$stage"
  printf '%s %s\n' "$(date -u -Is)" "$step"
}
admin() { /usr/bin/python3 -B -I "$root/admin.py" "$1"; }
user_cmd() { /usr/bin/setpriv --reuid="$reader_user" --regid="$reader_user" --clear-groups --no-new-privs --reset-env -- "$@"; }
before() { docker compose -p "$site" --env-file "$env_file" -f "$old" -f "$hl" "$@"; }
after() { docker compose -p "$site" --env-file "$env_file" -f "$old" -f "$hl" -f "$root/compose.yaml" "$@"; }
unchanged() {
  [[ $(docker inspect -f '{{.Id}}' "$site-fetcher-1") == "$fetcher_id" ]] &&
  [[ $(docker inspect -f '{{.Id}}' "$site-worker-1") == "$worker_id" ]] &&
  [[ $(docker inspect -f '{{.State.Running}}' "$site-worker-1") == true ]] &&
  [[ $(docker inspect -f '{{.State.Health.Status}}' "$pg") == healthy ]]
}
probe() {
  local port route result
  for port in 9280 9281; do
    for route in api/health ai; do
      result=$(curl -q --noproxy '*' --max-time 18 -o /dev/null -sw '%{response_code}' "http://127.0.0.1:$port/$route") || return 1
      [[ $result == 200 ]] || return 1
    done
  done
  for route in api/health ai; do
    result=$(curl -q --noproxy '*' --max-time 18 --resolve attention.noveltystudio.cn:443:127.0.0.1 -o /dev/null -sw '%{response_code}' "https://attention.noveltystudio.cn/$route") || return 1
    [[ $result == 200 ]] || return 1
  done
  unchanged
}
canary_active=0
changed=0
listener=0
rollback() {
  local problem=0
  if (( listener ));then
    systemctl disable --now "$unit" "$browser" || problem=1
  fi
  if [[ -f $stamp.schema ]];then admin disable || problem=1;fi
  if (( changed ));then
    before up -d --wait --wait-timeout 130 --pull never --no-build --no-deps web compatibility || problem=1
    probe || problem=1
  fi
  if [[ -e $prod/current-cards && $(cat "$prod/current-cards") == "$id" ]];then
    printf 'off\n' >"$prod/current-cards"
  fi
  return "$problem"
}
close_canary() {
  if ((canary_active));then
    docker stop -t 6 "$canary" >/dev/null && docker rm "$canary" >/dev/null
    canary_active=0
  fi
}
failure() {
  local rc=$? where=$step
  trap - ERR
  set +e
  close_canary
  if [[ $action == activate && ( $changed == 1 || $listener == 1 ) ]];then
    if rollback;then status "rolled_back_$where";else status "check_rollback_$where";fi
  else status "failed_$where";fi
  exit "$rc"
}
status preflight
trap failure ERR
[[ "$(stat -c %u:%a "$env_file")" == 0:600 && ! -L "$env_file" ]]
[[ "$(cat "$prod/current")" == "$parent" && "$(cat "$prod/current-reader")" == "$reader" ]]
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$pg")" == healthy ]]
[[ "$(docker inspect -f '{{.Config.Image}}' "$site-fetcher-1")" == "attention-production-fetcher:$reader" ]]
[[ "$(docker network inspect -f '{{.Internal}}' "$ATTENTION_DATABASE_NETWORK")" == true && -z "$(docker port "$pg")" ]]
worker_id=$(docker inspect -f '{{.Id}}' "$site-worker-1")
fetcher_id=$(docker inspect -f '{{.Id}}' "$site-fetcher-1")
before config -q
after config -q
assert_readiness(){
  systemctl is-active --quiet "$unit" && systemctl is-active --quiet "$browser" &&
  [[ -S /run/attention-owner/wx.sock && -f /run/attention-owner/ready && -S /run/attention-owner-browser.sock ]] &&
  [[ "$(docker inspect -f '{{.Config.Image}}' "$site-web-1")" == "$image" ]] &&
  [[ "$(docker inspect -f '{{.Config.Image}}' "$site-compatibility-1")" == "$image" ]] &&
  probe
}
audit(){
  local tmp
  tmp=$(mktemp /run/attention-release/.owner-XXXXXXXX)
  admin audit >"$tmp" || return 1
  install -m 0640 -g "$reader_user" "$tmp" "$stage.json"
  install -m 0600 "$tmp" "$stamp.report"
  rm -f "$tmp"
}
if [[ $action == rollback ]];then
  [[ $(cat "$prod/current-cards") == "$id" && -e $stamp.schema ]]
  changed=1;listener=1
  rollback
  status rolled_back
  exit 0
fi
if [[ $action == verify ]];then
  [[ $(cat "$prod/current-cards") == "$id" ]]
  assert_readiness
  audit
  status verified
  exit 0
fi
[[ ! -e "$prod/current-cards" || $(cat "$prod/current-cards") == off ]]
[[ "$(docker inspect -f '{{.Config.Image}}' "$site-web-1")" == "attention-production-web:$parent" ]]
[[ "$(docker inspect -f '{{.Config.Image}}' "$site-compatibility-1")" == "attention-production-web:$parent" ]]
[[ ! -e "$stamp.activated" ]]
# Never enable an independent automatic hosted summary on this release.
docker exec "$site-worker-1" node -e 'process.exit(process.env.ATTENTION_AI_API_KEY?.trim()?1:0)'
[[ "$(df -Pk /var/lib/docker|awk 'END{print $4}')" -gt 2200000 ]]
[[ "$(awk '/^MemAvailable:/{print $2}' /proc/meminfo)" -gt 2250000 ]]
probe
if [[ ! -f $stamp.schema ]];then
  status checking_owner
  admin check
fi
status checking_browser
user_cmd /bin/bash -ec '
  cd "$1"
  [[ "$(stat -c %u:%a .)" == "$(id -u):700" && ! -L "$1" && -d ../private-browser && ! -L ../private-browser ]]
  [[ "$(stat -c %u:%a ../private-browser)" == "$(id -u):700" && ! -S bridge/connect.sock ]]
  test -x runtime/usr/bin/bwrap
  test -d app/node_modules/playwright-core
  test -f judge/worker.cjs && test -f judge/candidates.json
  sha256sum --status --check -
' _ "$live" < browser.sha256
status preparing_web
docker build --network=none --pull=false --build-arg "WEB_PARENT=$parent" -t "$image" "$root/web"
[[ "$(docker image inspect -f '{{.Config.User}}' "$image")" == node ]]
if [[ ! -f $stamp.schema ]];then
  status backup
  backup=/data/attention-production/backups/owner-reader/$id
  install -d -m 0700 "$backup"
  snap="$backup/before-$(date -u +%Y%m%dT%H%M%SZ).dump"
  docker exec "$pg" sh -ec 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6 --no-password' >"$snap.partial"
  [[ -s $snap.partial ]]
  docker exec -i "$pg" pg_restore --list <"$snap.partial" >/dev/null
  mv "$snap.partial" "$snap"
  sha256sum "$snap" >"$snap.sha256"
  status trial
  admin dry
fi
status installing_service_files
if [[ -e $app ]];then [[ -f $stamp.prepared && ! -L $app && $(stat -c '%u:%a' "$app") == 0:755 ]];fi
if [[ -e /etc/systemd/system/$unit ]];then [[ -f $stamp.prepared ]];fi
install -d -m 0755 "$app" "$engine"
: >"$stamp.prepared"
for x in worker.py service.py relay.py resolve-db.py isolated.py check_pipeline.py;do install -m 0644 "$x" "$engine/$x";done
install -m 0644 device.py "$app/device.py"
[[ "$(sha256sum driver.deb|cut -d' ' -f1)" == 4c4447ca5383ec8c1b26b3bae64ef28f31714fe06d0f70daf31ee187f779be23 ]]
install -d -m 0755 "$engine/driver"
dpkg-deb -x driver.deb "$engine/driver"
user_cmd /usr/bin/env PYTHONPATH="$engine/driver/usr/lib/python3/dist-packages" /usr/bin/python3 -B -s -c 'import psycopg2'
for x in "$runner" "$browser" "$unit"; do
  sed "s/@RELEASE@/$id/g;s/@OWNER_USER@/$reader_user/g;s/@BROWSER_ID@/$browser_id/g" "$x" > "$engine/$x"
  install -m 0644 "$engine/$x" "/etc/systemd/system/$x"
done
systemctl daemon-reload
systemd-analyze verify "/etc/systemd/system/$unit" "/etc/systemd/system/$browser" "/etc/systemd/system/$runner"
if [[ ! -f $stamp.schema ]];then
  status installing_schema
  admin install
  : > "$stamp.schema"
fi
status checking_web
docker compose version --short
after run --no-deps --pull never -d --name "$canary" web >/dev/null
canary_active=1
healthy=0
for n in $(seq 1 18);do
  if docker exec "$canary" node -e 'Promise.all(["api/health","ai"].map(async p=>{const r=await fetch("http://127.0.0.1:3000/"+p,{signal:AbortSignal.timeout(8000)});const text=await r.text();if(!r.ok||p==="ai"&&(!text.includes("public-feed")||text.includes("NEXT_UNSTABLE_RETHROW")||text.includes("Application error:")))throw Error()})).catch(()=>process.exit(1))';then healthy=1;break;fi
  sleep 2
done
[[ "$healthy" == 1 ]]
close_canary
status checking_listener
user_cmd /usr/bin/touch -- "$live/production.enabled"
listener=1
systemctl start "$browser"
systemd-run --quiet --collect --wait --pipe --unit=attention-owner-selfcheck.service -p User="$reader_user" -p Group="$reader_user" \
  -p NoNewPrivileges=yes -p ReadOnlyPaths="/proc /sys" -p PrivateTmp=yes -p ProtectControlGroups=true \
  -p ProtectSystem=full -p LockPersonality=true -p RuntimeMaxSec=70 \
  /usr/bin/python3 -B -s "$engine/check_pipeline.py" </dev/null
systemctl start "$unit"
for n in $(seq 1 24); do
  if [[ -f /run/attention-owner/ready && -S /run/attention-owner/wx.sock ]];then break;fi
  sleep 1
done
systemctl is-active --quiet "$unit"
[[ -f /run/attention-owner/ready && -S /run/attention-owner/wx.sock ]]
status switching_web
changed=1
after up -d --wait --wait-timeout 140 --pull never --no-build --no-deps web compatibility
status checking_routes
assert_readiness
systemctl enable "$unit" "$browser"
status binding_active_collection
admin activate
: >"$stamp.activated"
printf '%s\n' "$id" >"$prod/current-cards"
status observing_owner_batch
# Wait only for this finite acceptance set. A source challenge is a
# terminal outcome. Never try to turn a challenge into a successful read.
for attempt in $(seq 1 50);do
  audit
  if python3 -B -I -c 'import json,sys; r=json.load(open(sys.argv[1]));sys.exit(any(x["status"] in ("reading","pending") for x in r))' "$stamp.report";then break;fi
  sleep 5
done
assert_readiness
audit
status active

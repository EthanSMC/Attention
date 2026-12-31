#!/bin/bash
# First promotion only. Keep existing PostgreSQL, runtime roles, app secrets
# and all non-Attention services untouched. No schema migration is performed.
set -eEuo pipefail
umask 077
[[ $EUID == 0 && $# == 1 ]] || exit 2
cd "$(dirname "$0")/../.."
root=$PWD
op=$1
case "$op" in prepare|http|activate|verify|rollback) ;; *) exit 2;; esac
release=$(python3 -B deploy/production/check.py manifest)
[[ "$root" == "/opt/attention-production/releases/$release" ]] || exit 3
domain=attention.noveltystudio.cn
legacy=attention-staging.noveltystudio.cn
old=/opt/attention-staging/app
prod=/var/lib/attention-production
source_env=/etc/attention-staging/compose.env
conf=/etc/nginx/conf.d/attention.conf
old_conf=/etc/nginx/conf.d/attention-staging.conf
mkdir -p "$prod" /run/attention-release
chmod 0755 /run/attention-release
progress="/run/attention-release/$release-$op"
step=init
status() {
  step="$1"
  printf '%s\n' "$step" >"$progress"
  chmod 0644 "$progress"
  printf '%s %s\n' "$(date -Is)" "$step"
}
exec 9>/var/lib/attention-staging/operation.lock
flock -n 9 || { status deployment_busy; exit 4; }
exec >> "$prod/$release-$op.log" 2>&1
status preflight
export HL_RELEASE="$release"
pg=attention-staging-postgres-1
old_worker=attention-staging-worker-1
old_web=attention-staging-web-1
old_fetcher=attention-staging-fetcher-1
compose() {
  docker compose -p attention-production -f deploy/production/compose.yaml --env-file "$source_env" "$@"
}
ready() {
  local n
  for n in $(seq 1 45); do
    if curl -q --noproxy '*' -sf -m 3 "http://127.0.0.1:$1/api/health" >/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}
nginx_reload() { nginx -t && systemctl reload nginx; }
# A successful reload signals the master. Old workers may still be accepting
# connections with the previous certificates and locations at this point.
wait_route() {
  local n actual
  for n in $(seq 1 20); do
    if actual=$(curl -q --noproxy '*' -sS --max-time 3 --resolve "$1:443:127.0.0.1" \
      -o /dev/null -w '%{http_code}|%{redirect_url}' "https://$1$2") && [[ "$actual" == "$3" ]]; then
      return 0
    fi
    sleep 1
  done
  printf 'route not ready: %s%s\n' "$1" "$2" >&2
  return 1
}
ready_routes() {
  wait_route "$domain" /api/health '200|' &&
    wait_route "$legacy" / "302|https://$domain/"
}
check_hl() { compose exec -T fetcher node --input-type=module - <deploy/production/check-hl.mjs; }
switched=0
restore() {
  set +e
  local ok=0
  if [[ -f "$prod/$release/nginx-before.conf" ]]; then
    docker start "$old_fetcher" "$old_web" >/dev/null || ok=1
    ready 9199 || ok=1
    if compose stop --timeout 90 worker && [[ "$(docker inspect -f '{{.State.Running}}' attention-production-worker-1)" == false ]]; then
      docker start "$old_worker" >/dev/null || ok=1
      [[ "$(docker inspect -f '{{.State.Running}}' "$old_worker")" == true ]] || ok=1
    else
      printf 'could not confirm worker stopped\n' >&2
      ok=1
    fi
    install -m 0644 "$prod/$release/nginx-before.conf" "$old_conf" || ok=1
    # On rollback leave a valid TLS endpoint pointing browsers back to the original URL.
    if [[ -f /etc/letsencrypt/live/$domain/fullchain.pem ]]; then
      install -m 0644 deploy/production/rollback.conf "$conf" || ok=1
    else
      install -m 0644 deploy/production/bootstrap.conf "$conf" || ok=1
    fi
    nginx_reload || ok=1
    wait_route "$legacy" /api/health '200|' || ok=1
    if [[ -f /etc/letsencrypt/live/$domain/fullchain.pem ]]; then
      wait_route "$domain" / "302|https://$legacy/" || ok=1
    fi
    if ((ok == 0)); then
      printf '%s\n' 'previous' >"$prod/current"
      status rolled_back
    else
      status rollback_needs_attention
    fi
  else
    status rollback_record_missing
    ok=1
  fi
  return "$ok"
}
failed() {
  local rc=$? where=$step
  trap - ERR
  status "failed_$where"
  if ((switched)); then restore || true; fi
  exit "$rc"
}
trap failed ERR
[[ -f "$source_env" && ! -L "$source_env" && "$(stat -c %u:%a "$source_env")" == 0:600 ]]
[[ "$(git -C "$old" rev-parse HEAD)" == c0628d25e9fc573310e216304bf0a37c17ac780e ]]
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$pg")" == healthy ]]
ATTENTION_DATABASE_NETWORK=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' "$pg")
export ATTENTION_DATABASE_NETWORK
[[ "$ATTENTION_DATABASE_NETWORK" =~ ^attention-staging[_-]database$ ]]
[[ "$(docker network inspect -f '{{.Internal}}' "$ATTENTION_DATABASE_NETWORK")" == true ]]
[[ -z "$(docker port "$pg")" ]]
compose config --quiet
if [[ "$op" == rollback ]]; then trap - ERR; restore; exit; fi
check_schema() {
  local count
  count=$(docker exec "$pg" sh -ec 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM drizzle.__drizzle_migrations"')
  [[ "$count" == 39 ]]
}
check_sources() {
  [[ "$(docker inspect -f '{{.Config.Image}}' "$old_web")" == attention-staging-web:c0628d25e9fc ]]
  [[ "$(docker inspect -f '{{.Config.Image}}' "$old_worker")" == attention-staging-worker:c0628d25e9fc ]]
  [[ "$(docker inspect -f '{{.Config.Image}}' "$old_fetcher")" == attention-staging-fetcher:c0628d25e9fc ]]
}
verify_web() {
  ready 9280
  ready 9281
  python3 -B deploy/production/check.py internal
  check_hl
}
# A deployment-script-only correction can use the exact images that passed
# private checks. Reject reuse if any other file or image has changed.
reuse_images() {
  local prior=$1 dir service name image
  [[ "$prior" =~ ^[a-f0-9]{16}$ && "$prior" != "$release" && -f "$prod/$prior/prepared" ]]
  dir="/opt/attention-production/releases/$prior"
  [[ "$(python3 -B "$dir/deploy/production/check.py" manifest)" == "$prior" ]]
  python3 -B - "$dir" <<'PY'
import json, pathlib, sys
def inputs(root):
    files = json.loads((pathlib.Path(root) / "RELEASE.json").read_text())["files"]
    del files["deploy/production/promote.sh"]
    return files
if inputs(sys.argv[1]) != inputs("."):
    raise SystemExit("build inputs changed")
PY
  for service in fetcher worker web; do
    name="attention-production-$service"
    image=$(docker image inspect -f '{{.Id}}' "$name:$prior")
    [[ "$image" == "$(docker inspect -f '{{.Image}}' "$name-1")" ]]
    docker tag "$image" "$name:$release"
  done
}
if [[ "$op" == prepare ]]; then
  status check_source_and_db
  check_sources
  check_schema
  [[ ! -e "$prod/current" ]]
  free=$(df -Pk /var/lib/docker | awk 'NR==2{print $4}')
  [[ "$free" -ge 4194304 ]]
  [[ "$(df -Pk /data | awk 'NR==2{print $4}')" -ge 5242880 ]]
  [[ "$(awk '/MemAvailable/ {print $2}' /proc/meminfo)" -ge 3145728 ]]
  [[ "$(docker inspect -f '{{.State.Running}}' "$old_worker")" == true ]]
  [[ -z "$(compose ps --status running -q worker)" ]]
  ready 9199
  if [[ -n "${ATTENTION_REUSE_IMAGES:-}" ]]; then
    status checking_images
    reuse_images "$ATTENTION_REUSE_IMAGES"
  else
    [[ "$free" -ge 8388608 ]]
    for service in fetcher worker web; do
      status "building_$service"
      docker build --progress=plain --target "$service" -t "attention-production-$service:$release" .
    done
  fi
  status starting_private
  compose up -d --wait --wait-timeout 200 fetcher learner web compatibility
  status checking_private
  verify_web
  mkdir -p "$prod/$release"
  touch "$prod/$release/prepared"
  status prepared
  exit 0
fi
[[ -f "$prod/$release/prepared" ]]
if [[ "$op" == http ]]; then
  status preparing_acme
  [[ ! -e "$prod/current" ]]
  if [[ -e "$conf" ]]; then cmp "$conf" deploy/production/bootstrap.conf; fi
  mkdir -p /var/www/certbot/.well-known/acme-challenge
  chmod 0755 /var/www/certbot/.well-known/acme-challenge
  install -m 0644 deploy/production/bootstrap.conf "$conf"
  if ! nginx_reload; then rm -f -- "$conf"; status acme_config_failed; exit 1; fi
  marker=/var/www/certbot/.well-known/acme-challenge/attention-"$release"
  printf '%s' "$release" >"$marker"
  chmod 0644 "$marker"
  [[ "$(curl --noproxy '*' -fsS -m 5 -H "Host: $domain" "http://127.0.0.1/.well-known/acme-challenge/attention-$release")" == "$release" ]]
  status http_ready
  exit 0
fi
if [[ "$op" == verify ]]; then
  [[ "$(cat "$prod/current")" == "$release" ]]
  verify_web
  ready_routes
  python3 -B deploy/production/check.py https
  check_schema
  [[ "$(compose ps --status running -q worker | wc -l)" == 1 ]]
  [[ "$(docker inspect -f '{{.State.Running}}' "$old_worker")" == false ]]
  status verified
  exit 0
fi
status before_activation
[[ ! -e "$prod/current" || "$(cat "$prod/current")" == previous ]]
check_sources
check_schema
verify_web
[[ "$(docker inspect -f '{{.State.Running}}' "$old_worker")" == true ]]
[[ -z "$(compose ps --status running -q worker)" ]]
if ! cmp -s "$conf" deploy/production/bootstrap.conf; then
  cmp "$conf" deploy/production/rollback.conf
  wait_route "$domain" / "302|https://$legacy/"
fi
[[ "$(getent ahostsv4 "$domain" | awk '{print $1}' | sort -u)" == "${ATTENTION_ECS_IPV4:?set the verified origin address}" ]]
status certificate
certbot certonly --non-interactive --webroot -w /var/www/certbot --cert-name "$domain" -d "$domain" --keep-until-expiring
openssl x509 -checkend 86400 -noout -in "/etc/letsencrypt/live/$domain/fullchain.pem"
status backup
backup="/data/attention-production/backups/$release"
mkdir -p "$backup"
file="$backup/before-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker exec "$pg" sh -ec 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6 --no-password' > "$file.partial"
[[ -s "$file.partial" ]]
docker exec -i "$pg" pg_restore --list < "$file.partial" >/dev/null
mv "$file.partial" "$file"
sha256sum "$file" > "$file.sha256"
status restore_drill
bash deploy/staging/restore-drill.sh "$file"
cp -p "$old_conf" "$prod/$release/nginx-before.conf"
status switching_worker
switched=1
docker stop -t 90 "$old_worker" >/dev/null
compose up --no-deps -d --wait --wait-timeout 90 worker
status switching_web
install -m 0644 deploy/production/attention.conf "$conf"
python3 -B deploy/production/legacy.py "$old_conf"
nginx_reload
status waiting_for_routes
ready_routes
status checking_https
python3 -B deploy/production/check.py https
check_hl
[[ "$(compose ps --status running -q worker | wc -l)" == 1 ]]
[[ "$(docker inspect -f '{{.State.Running}}' "$old_worker")" == false ]]
printf '%s\n' "$release" >"$prod/current"
switched=0
rm -f -- "/var/www/certbot/.well-known/acme-challenge/attention-$release"
status activated

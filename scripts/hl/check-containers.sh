#!/bin/bash
# Use only the local Docker engine. This exercise has no host ports, no
# external network, no model key, and no access to the application database.
set -euo pipefail
umask 077
dir=$(cd "$1" && pwd)
base=$(cd "$2" && pwd)
old=$(cd "$3" && pwd)
id=$(python3 -B "$dir/verify.py")
test "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" != "" || exit 1
case "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" in unix://*) ;; *) exit 2;; esac
[[ -z "${DOCKER_HOST:-}" || "$DOCKER_HOST" == unix://* ]] || exit 2
tmp=$(mktemp -d)
project="hlqa-$(date +%s)-$$"
mkdir "$tmp/secrets" "$tmp/base"
chmod 0755 "$tmp" "$tmp/secrets"
cat >"$tmp/base/Dockerfile" <<'DOCKER'
FROM node:24.11.1-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node previous.cjs /app/hl.cjs
RUN mkdir -p /var/lib/attention-hl && chown node:node /var/lib/attention-hl && chmod 0700 /var/lib/attention-hl
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.FETCHER_PORT||'4100')+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node","index.cjs"]
DOCKER
cp "$old/previous.cjs" "$tmp/base/"
export HL_RELEASE=e60cd8f248b6937f HL_READER_RELEASE="$id" HL_SECRET_DIRECTORY="$tmp/secrets"
export ATTENTION_DATABASE_NETWORK="$project-unused"
export FETCHER_SHARED_SECRET="testing-only-$project-not-live-secret"
export ATTENTION_AUTH_SECRET=test ATTENTION_CHANNEL_ADAPTER_SECRET=test ATTENTION_CHANNEL_PAIRING_SECRET=test
export ATTENTION_CHANNEL_SECRET=test ATTENTION_HMAC_SECRET=test ATTENTION_TRUSTED_CLIENT_SOURCE_HEADER=x-test
export DATABASE_URL=unused WORKER_DATABASE_URL=unused
cat >"$tmp/test.yaml" <<EOF
services:
  fetcher:
    image: $project:v2
  learner:
    image: $project:v2
  writer:
    image: $project:v2
networks:
  writer-outbound: { internal: true }
  application: { internal: true }
volumes:
  history: { name: $project-history }
  writer-quota: { name: $project-quota }
  writer-socket: { name: $project-socket }
EOF
qa() {
  docker compose -p "$project" --env-file /dev/null -f "$base/deploy/production/compose.yaml" \
    -f "$dir/compose.yaml" -f "$tmp/test.yaml" "$@"
}
cleanup() {
  qa down -v --timeout 4 >/dev/null 2>&1 || true
  docker volume rm "$project-original" "$project-history" >/dev/null 2>&1 || true
  docker image rm "$project:v2" "$project:v1" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
qa config --format json | python3 -c '
import json,sys
d=json.load(sys.stdin);s=d["services"]
assert s["learner"]["network_mode"]=="none"
assert all("ports" not in s[k] for k in ("learner","fetcher","writer"))
assert set(s["writer"]["networks"])=={"writer-outbound"}
assert all(d["networks"][n]["internal"] for n in ["writer-outbound","application"])
assert all(all(k not in s[n].get("environment",{}) for k in ["DATABASE_URL","WORKER_DATABASE_URL","ATTENTION_AI_API_KEY"]) for n in ("writer","learner","fetcher"))
assert all(d["volumes"][name]["name"].startswith("hlqa-") for name in ["writer-socket","writer-quota","history"])
print("PASS isolated compose")
'
docker build --network none --pull=false -t "$project:v1" "$tmp/base" >/dev/null
docker build --network none --pull=false --build-arg "READER_BASE=$project:v1" -t "$project:v2" "$dir/image" >/dev/null
docker volume create "$project-original" >/dev/null
docker volume create "$project-history" >/dev/null
for lane in generic_web xiaohongshu wechat_official_article; do
  docker run --rm --network none -v "$project-original:/var/lib/attention-hl" "$project:v1" node /app/hl.cjs train "$lane"
done
# Exercise the identical cold copy code used by the live promotion.
sed -n "/<<'JS'$/,/^JS$/p" "$dir/promote.sh" | sed '1d;$d' >"$tmp/copy.mjs"
test -s "$tmp/copy.mjs"
docker run --rm -i --network none --read-only -v "$project-original:/previous:ro" -v "$project-history:/var/lib/attention-hl" "$project:v2" node --input-type=module - <"$tmp/copy.mjs"
qa up --no-deps -d --wait --wait-timeout 65 writer
qa up --no-deps -d --wait --wait-timeout 65 fetcher learner
qa exec -T learner node /app/hl.cjs agent-status | python3 -c '
import json,sys
d=json.load(sys.stdin)
assert d["gateway"]=={"model":"deepseek-flash","configured":False,"used":0}
assert all(s["stage"]=="shadow" and s["rounds"]==0 for s in d["lanes"])
print("PASS inherited 3 lanes and missing key held at zero calls")
'
qa exec -T fetcher node --input-type=module - <"$dir/smoke.mjs"
docker run --rm --network none -v "$project-original:/var/lib/attention-hl" "$project:v1" node /app/hl.cjs status | python3 -c '
import json,sys
s=json.load(sys.stdin)
assert len(s)==3 and all(e["round"]==1 and "codingRounds" not in e for e in s.values())
print("PASS intact rollback volume")
'

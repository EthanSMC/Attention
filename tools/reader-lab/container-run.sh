#!/bin/bash
# Admin-operated, version-pinned reader research. Nothing here edits the
# production reader, app, routing, permissions or user data.
set -eEuo pipefail
umask 077
[[ $EUID == 0 ]]
case "${1:-}:$#" in
  reference:2|model:2|replay:2|check:2|recover:3) ;;
  *) echo 'expected phase, release, and for recover only, source release' >&2; exit 2 ;;
esac
cd "$(dirname "$0")"
here=$PWD
phase=$1
id=$2
[[ "$id" =~ ^[0-9a-f]{16}$ && "$here" == "/opt/attention-production/experiments/$id" ]]
state="/var/lib/attention-production/experiments/$id"
status="/run/attention-release/$id-$phase"
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 3
exec >>"$state/$phase.log" 2>&1
set_status() { printf '%s\n' "$1" >"$status"; chmod 0644 "$status"; }
trap 'set_status failed' ERR
set_status validating
sha256sum -c manifest.sha256 >/dev/null
[[ $(cat /var/lib/attention-production/current-reader) == 9dffe2894afb00f4 ]]
image=attention-production-fetcher:9dffe2894afb00f4
writer=attention-production-writer-1
[[ $(docker inspect -f '{{.Config.Image}}' "$writer") == "$image" ]]
[[ $(docker inspect -f '{{.Config.User}}' "$writer") == node ]]
[[ $(docker inspect -f '{{.State.Health.Status}}' "$writer") == healthy ]]
[[ $(docker inspect -f '{{.State.Health.Status}}' attention-production-fetcher-1) == healthy ]]
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' attention-production-learner-1) == none ]]
[[ $(awk '/MemAvailable/ {print $2}' /proc/meminfo) -ge 1048576 ]]
# tmpfs is for non-sensitive scratch; the model VM has no file bindings.
# The only writable mount is the trial directory. The approved input corpus
# and oracle are separate, read-only mounts in the evaluator.
judge() {
  local run=$1 step=$2
  timeout --kill-after=7s 90s docker run --rm --pull never --network none --read-only --pids-limit=48 \
   --security-opt no-new-privileges:true --cap-drop ALL --cpus 0.6 --memory 320m --memory-swap 320m \
   --tmpfs /tmp:rw,noexec,nosuid,nodev,size=4m --user 1000:1000 \
   -v "$here/lab.cjs:/opt/lab.cjs:ro" -v "$state/$run:/trial:rw" \
   -v "$here/public-html:/trial/public-html:ro" -v "$here/index.cjs:/trial/index.cjs:ro" \
   -v "$here/platform-cases.jsonl:/trial/platform-cases.jsonl:ro" -v "$here/signals.json:/trial/signals.json:ro" \
   "$image" node --max-old-space-size=200 /opt/lab.cjs "$step" /trial "$id"
}
create_run(){
  local run=$1
  [[ ! -e "$state/$run" ]]
  install -d -o 1000 -g 1000 -m 0700 "$state/$run"
}
advice(){
  local turn=$1 packet dest
  dest="$state/model/$turn-reply.json"
  [[ ! -e "$dest" ]]
  packet=$(base64 -w0 <"$state/model/$turn-task.json")
  [[ ${#packet} -le 24000 ]]
  # Trusted broker only. Generated code is JSON and is never given to a shell.
  timeout 105 docker exec -e "ATTENTION_LAB_PACKET=$packet" -i "$writer" node --input-type=commonjs - <"$here/broker.cjs" >"$state/reply.tmp"
  install -o 1000 -g 1000 -m 0400 "$state/reply.tmp" "$dest"
  rm -- "$state/reply.tmp"
}
publish_report(){
  local run=$1
  python3 -B - "$state/$run" "$state/$run-archive.json" <<'PY'
import json,pathlib,sys
root,out=map(pathlib.Path,sys.argv[1:])
files={}
for name in ('frozen','verdict','summary'):
 f=root/(name+'.json')
 assert f.is_file() and not f.is_symlink() and f.stat().st_size<=3500000
 files[name]=json.loads(f.read_text())
assert not files["summary"]["serving"]
out.write_text(json.dumps(files,ensure_ascii=False))
PY
  install -g "$(id -g -- "${ATTENTION_READER_USER:?set the unprivileged account}")" -m 0640 "$state/$run-archive.json" "/run/attention-release/$id-$run-archive.json"
}
if [[ $phase == reference ]];then
  create_run reference
  set_status reference_only
  judge reference reference
  judge reference replay
  publish_report reference
elif [[ $phase == model ]];then
  [[ $(cat "/run/attention-release/$id-reference") == complete ]]
  [[ ! -e "$state/model" ]]
  docker exec "$writer" node /app/hl.cjs gateway-health | python3 -c 'import json,sys;g=json.load(sys.stdin);assert g["configured"] and g["model"]=="deepseek-flash" and g["used"]<=10'
  create_run model
  set_status draft
  judge model draft
  advice draft
  set_status dev_and_revision
  judge model revise
  advice revise
  set_status sealed_eval
  judge model freeze
  judge model replay
  publish_report model
elif [[ $phase == recover ]];then
  # Import only already billed replies. This path has no model dispatch.
  # The source is a sibling experiment with the same anonymous signals.
  from=${3:-}
  [[ $from =~ ^[0-9a-f]{16}$ && $from != "$id" && ! -e "$state/model" ]]
  previous="/var/lib/attention-production/experiments/$from/model"
  cmp "$here/signals.json" "/opt/attention-production/experiments/$from/signals.json"
  create_run model
  for name in draft-reply revise-reply revise-task;do
    file="$previous/$name.json"
    [[ ! -L "$file" && -f "$file" && $(stat -c %s "$file") -le 24000 ]]
    install -m 0400 -o 1000 -g 1000 "$file" "$state/model/$name.json"
  done
  printf '%s\n' "$from" >"$state/receipt-parent"
  set_status checking_saved_replies
  judge model freeze
  set_status replaying
  judge model replay
  publish_report model
elif [[ $phase == replay ]];then
  judge model replay
  publish_report model
fi
docker exec "$writer" node /app/hl.cjs gateway-health >"$state/usage-$phase.json"
install -g "$(id -g -- "${ATTENTION_READER_USER:?set the unprivileged account}")" -m 0640 "$state/usage-$phase.json" "/run/attention-release/$id-$phase-usage.json"
[[ $(docker inspect -f '{{.State.Health.Status}}' attention-production-fetcher-1) == healthy ]]
curl -q -sfS --max-time 8 --noproxy '*' --resolve attention.noveltystudio.cn:443:127.0.0.1 https://attention.noveltystudio.cn/api/health >/dev/null
set_status complete

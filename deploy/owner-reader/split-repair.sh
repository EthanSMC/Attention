#!/bin/bash
# Upgrade the original pinned listener in place. Do not touch the website,
# credentials, browser profile, Web containers, WX or previous readers.
set -eEuo pipefail
umask 077

reader_user=${ATTENTION_READER_USER:?set the dedicated unprivileged account}
[[ "$reader_user" =~ ^[a-z_][a-z0-9_-]{0,30}$ && "$reader_user" != root ]]
[[ "$(id -u "$reader_user")" != 0 && "$(id -gn "$reader_user")" == "$reader_user" ]]
browser_id=${ATTENTION_BROWSER_ID:?set the isolated browser directory ID}
[[ "$browser_id" =~ ^[0-9a-f]{16}$ ]]
id=${OWNER_RELEASE:?the affected release ID is required}
[[ "$id" =~ ^[0-9a-f]{16}$ ]]
release=/opt/attention-production/cards/$id
cd "$release"
[[ $EUID == 0 && $(cat /var/lib/attention-production/current-cards) == "$id" ]]
exec 9>/var/lib/attention-staging/operation.lock
flock -n 9
app=/opt/attention-owner-reader/$id
unit=attention-owner.service
sock=attention-owner-browser.socket
child=attention-owner-browser@.service
system=/etc/systemd/system
stage=/run/attention-release/$id-reader
audit=/run/attention-release/$id-cards.json
src=/var/tmp/attention-card-$id
stamp=/var/lib/attention-production/cards-$id
install -m 0640 -g "$reader_user" /dev/null "$stage"
exec >>"$stamp.isolation.log" 2>&1
state(){ section=$1; printf '%s\n' "$section" >"$stage";echo "$section"; }
state validating
switched=0
failed(){
  local rc=$?
  trap - ERR
  set +e
  if (( switched ));then
    systemctl stop "$unit"
    install -m 0644 "$release/previous-worker.py" "$app/worker.py"
    install -m 0644 "$release/previous-main.service" "$app/$unit"
    install -m 0644 "$app/$unit" "$system/$unit"
    systemctl daemon-reload
    systemctl start "$unit"
    systemctl disable --now "$sock"
  fi
  state "failed_$section"
  exit "$rc"
}
trap failed ERR
[[ "$(sha256sum "$system/$unit"|cut -d' ' -f1)" == a722558252da33a905986cbd9ce032cd53ece692180547faa6f2f744760b583c ]]
[[ "$(sha256sum "$app/worker.py"|cut -d' ' -f1)" == d75451c7cd0c4a16632f8ddcd1f35027fef809f2f91f902b260ac87cb37267a3 ]]
[[ ! -e $stamp.browser-reset ]]
setpriv --reuid="$reader_user" --regid="$reader_user" --clear-groups --no-new-privs --reset-env -- /usr/bin/cat "$src/src/isolated.tgz" > isolated.tgz
printf '%s  %s\n' @ISOLATED_SHA@ isolated.tgz |sha256sum --check --status -
bundle=$(mktemp -d "$release/isolation-XXXXXXXX")
tar -C "$bundle" --no-same-owner -xzf isolated.tgz
state browser_preflight
for f in "$sock" "$child" "$unit";do sed "s/@RELEASE@/$id/g;s/@OWNER_USER@/$reader_user/g;s/@BROWSER_ID@/$browser_id/g" "$bundle/$f" >"$bundle/new-$f";done
if [[ -f "$system/$sock" ]];then
  cmp "$system/$sock" "$bundle/new-$sock"
  systemctl stop "$sock"
fi
# An offline test in the actual system service context runs before any
# production program is replaced. The account session is never loaded.
demo="$app/preflight"
install -d -m 0755 "$demo"
for f in worker.py isolated.py check_pipeline.py; do install -m 0644 "$bundle/$f" "$demo/$f";done
for f in relay.py service.py; do install -m 0644 "$app/$f" "$demo/$f";done
sed "s@$app/isolated.py@$demo/isolated.py@" "$bundle/new-$child" > "$bundle/test-child"
install -m 0644 "$bundle/new-$sock" "$system/$sock"
install -m 0644 "$bundle/test-child" "$system/$child"
systemctl daemon-reload
systemd-analyze verify "$system/$sock" "$system/$child"
systemctl start "$sock"
probe(){
   systemd-run --quiet --collect --wait --pipe --unit=attention-owner-selfcheck.service -p User="$reader_user" -p Group="$reader_user" \
      -p NoNewPrivileges=yes -p ReadOnlyPaths="/proc /sys" -p PrivateTmp=yes -p ProtectControlGroups=true \
      -p ProtectSystem=full -p LockPersonality=true -p RuntimeMaxSec=70 \
      /usr/bin/python3 -B -s "$demo/check_pipeline.py" </dev/null
}
state offline_check
if ! probe;then
  err=$(journalctl --since '-90 seconds' -q -o cat --no-pager -u 'attention-owner-browser@*.service' |grep -E '^(offline_browser_init |reader channel stopped )'|tail -1 || true)
  case "$err" in
    *"mount proc"*) state offline_proc ;;
    *"uid_map"*|*"gid_map"*) state offline_map ;;
    *"overlay"*) state offline_overlay ;;
    *"PermissionError"*) state offline_permission ;;
    *"ValueError"*) state offline_peer ;;
    *) state offline_protocol ;;
  esac
  systemctl stop "$sock"
  false
fi
systemctl stop "$sock"
state installing_isolation
install -m 0600 "$app/worker.py" previous-worker.py
install -m 0600 "$system/$unit" previous-main.service
switched=1
for f in worker.py isolated.py check_pipeline.py;do install -m 0644 "$bundle/$f" "$app/$f";done
for f in "$child" "$unit" "$sock";do install -m 0644 "$bundle/new-$f" "$app/$f";install -m 0644 "$app/$f" "$system/$f";done
systemctl daemon-reload
systemctl enable --now "$sock"
state checking_exact_unit
probe
systemctl restart "$unit"
for i in $(seq 1 22);do
   if test -e /run/attention-owner/ready && test -S /run/attention-owner/wx.sock;then break;fi
   sleep 1
done
systemctl is-active --quiet "$unit"
[[ -S /run/attention-owner/wx.sock && -e /run/attention-owner/ready ]]
state restoring_only_failed_launches
install -m 0600 "$bundle/retry-startup.py" retry-startup.py
/usr/bin/python3 -E -B -s "$release/retry-startup.py"
: >"$stamp.browser-reset"
switched=0
state observing
for i in $(seq 1 54);do
  /usr/bin/python3 -I -B admin.py audit > "$stamp.report"
  install -m 0640 -g "$reader_user" "$stamp.report" "$audit"
  if python3 -B -I -c 'import json,sys; rows=json.load(open(sys.argv[1]));sys.exit(any(x["status"] in ("reading","pending") for x in rows))' "$stamp.report";then break;fi
  sleep 5
done
systemctl is-active --quiet "$unit"
systemctl is-active --quiet "$sock"
curl -q --noproxy '*' -fsS -m 10 http://127.0.0.1:9280/api/health >/dev/null
state active

#!/bin/bash
# Reproduce a slow Nginx reload offline. Load only the route/health functions
# from this checkout, without executing the privileged promotion entry point.
set -eEuo pipefail
cd "$(dirname "$0")/../.."
nfile="$(mktemp)"
trap 'rm -f "$nfile"' EXIT
sed -n '/^ready() {/,/^check_hl() {/p' deploy/production/promote.sh | sed '$d' >"$nfile"
source "$nfile"
domain=attention.noveltystudio.cn
legacy=attention-staging.noveltystudio.cn
sleep() { :; }
curl() {
  local i
  i=$(cat "$nfile")
  echo "$((i+1))" >"$nfile"
  [[ "$*" == *" --resolve "* && "$*" == *"--noproxy *"* && "$*" != *"insecure"* && "$*" != *" -k "* ]] || return 9
  if ((i == 0)); then return 60; fi
  if ((i == 1)); then printf '503|'; return 0; fi
  if [[ "$*" == *https://"$legacy"/ ]]; then
    printf '302|https://%s/' "$domain"
  else
    printf '200|'
  fi
}
echo 0 >"$nfile"
ready_routes
[[ $(cat "$nfile") == 4 ]]
echo "PASS waits for TLS and both routes"
echo 0 >"$nfile"
if wait_route "$domain" /api/health '302|https://wrong.invalid/' 2>/dev/null; then exit 1; fi
[[ $(cat "$nfile") == 20 ]]
echo "PASS refuses wrong redirect after bounded retries"
curl() { return 60; }
if ready_routes 2>/dev/null; then exit 1; fi
echo "PASS refuses persistent invalid certificate"
curl() { return 0; }
trap 'set +e; if ready 9199; then echo "PASS returns explicit recovery status"; exit 0; else exit 4; fi' ERR
false

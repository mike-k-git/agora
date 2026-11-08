#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 <passwords|leaks|methods> <base-url> <run-id> [container]" >&2
  exit 2
}

fail() {
  local step_name="$1" status="$2" show="${3:-}"
  printf '%s %s\n' "$step_name" "$status"
  if [ "$show" = body ]; then
    cat "$tmp_body"
    echo
  fi
  local since=$((run_id - 60))
  docker logs --since "$since" "$container" 2>&1 | grep -o '"ruleId":"[0-9]*"' | sort | uniq -c || true
  exit 1
}

forms() {
  local path="$1"

  echo "$path"
  echo "${path%/*}//${path##*/}"
  echo "${path%/*}/./${path##*/}"
  echo "${path%/*}/%2F${path##*/}"
}

post() {
  local path="$1" body="$2" token="${3:-}" content_type="${4:-application/json}"
  if [ -n "$token" ]; then
    curl --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -H "Content-Type: ${content_type}" \
      -H "Authorization: Bearer $token" \
      -d "$body" "$base_url$path" || true
  else
    curl --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -H "Content-Type: ${content_type}" \
      -d "$body" "$base_url$path" || true
  fi
}

cleanup() {
  if [ -n "$logged_in" ] && [ -z "$erased" ]; then
    post "/api/core/auth/account-erasure" "$(jq -nc --arg p "$password" '{password: $p}')" "$access_token" >/dev/null
  fi
  rm -f "$tmp_body"
}

post_forms() {
  local path="$1" body="$2" status="$3" form code type

  for form in $(forms "$path"); do
    code=$(post "$form" "$body")
    [ "$code" = "$status" ] || fail "form $form" "$code" "body"
  done

  for type in "${types[@]}"; do
    code=$(post "$path" "$body" "" "$type")
    [ "$code" = "$status" ] || fail "type $type $path" "$code" "body"
  done
}

passwords() {
  local values=("x' OR 1=1 --" "_CONF[path]=http://x" "<script>alert(1)</script>" "../../../etc/passwd" ";cat /etc/passwd" "<?php system('id'); ?>" "GET /x HTTP/1.1")
  for v in "${values[@]}"; do
    code=$(post "/api/core/auth/login" "$(jq -nc --arg e "nobody@example.com" --arg p "$sentinel$v" '{email: $e, password: $p}')")
    [ "$code" = 401 ] || fail "login $v" "$code" "body"
  done

  post_forms "/api/core/auth/login" "$(jq -nc --arg e "nobody@example.com" --arg p "$password" '{email: $e, password: $p}')" 401

  post_forms "/api/core/auth/account-erasure" "$(jq -nc --arg p "$token" '{password: $p}')" 401

  post_forms "/api/core/auth/logout" "$(jq -nc --arg r "$token" '{refreshToken: $r}')" 204

  post_forms "/api/core/auth/refresh" "$(jq -nc --arg r "$token" '{refreshToken: $r}')" 401

  post_forms "/api/core/invites/claim" "$(jq -nc --arg t "$token" '{token: $t}')" 401

  code=$(post "/api/core/auth/register" "$(jq -nc --arg e "$email" --arg p "$password" '{email: $e, password: $p}')" "" "${types[1]}")
  [ "$code" = 201 ] || fail "register" "$code" "body"

  code=$(post "/api/core/auth/login" "$(jq -nc --arg e "$email" --arg p "$password" '{email: $e, password: $p}')")
  [ "$code" = 200 ] || fail "login" "$code" "body"
  access_token=$(jq -r '.accessToken' "$tmp_body")
  logged_in=1

  code=$(post "/api/core/auth/account-erasure" "$(jq -nc --arg p "$password" '{password: $p}')" "$access_token")
  [ "$code" = 204 ] || fail "account-erasure" "$code"
  erased=1
}

probe() {
  local path="$1" content_type="$2" body="$3" next_action="${4:-}"
  if [ -n "$next_action" ]; then
    curl --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -b "$cookies" \
      -H "Content-Type: $content_type" \
      -H "Next-Action: $next_action" \
      -d "$body" "$base_url$path" || true
  else
    curl --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -b "$cookies" \
      -H "Content-Type: $content_type" \
      -d "$body" "$base_url$path" || true
  fi
}

get() {
  local path="$1"
  curl --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
    -b "$cookies" "$base_url$path" || true
}

form() {
  if (($# % 2)); then
    echo "odd number of arguments" >&2
    return 1
  fi

  jq -nr '$ARGS.positional | [range(0; length; 2) as $i | [.[$i],(.[$i+1] | @uri)] | join("=")] | join("&")' --args "$@"
}

message_holds() {
  local marker="$1" value="$2" since="$3"

  docker logs --since "$since" "$container" 2>&1 |
    jq -enR --arg m "$marker" --arg v "$value" '[inputs | fromjson? | select(.transaction.request.uri | contains($m)) | .transaction.messages ] | tostring | ascii_downcase | contains($v | ascii_downcase)' >/dev/null
}

wait_for_records() {
  local markers="$1" since="$2" marker
  for marker in $markers; do
    local i=0
    until docker logs --since "$since" "$container" 2>&1 | jq -enR --arg m "$marker" '[inputs | fromjson? | select(.transaction.request.uri | contains($m))] | length > 0' >/dev/null; do
      i=$((i + 1))
      [ "$i" -ge 5 ] && fail "record ${marker} missing" "none"
      sleep 1
    done
  done
}

leaks() {
  local login_body sqli="1%27%20OR%20%271%27%3D%271" markers="A${run_id} B${run_id}"
  login_body=$(jq -nc --arg e "$email" --arg p "$password" '{email: $e, password: $p}')

  code=$(probe "/api/core/auth/login?probe=A${run_id}&q=${sqli}" "application/json" "$login_body")
  [ "$code" = 403 ] || fail "probe A" "$code" "body"

  local array_body
  array_body="$(jq -nc --arg e "$email" --arg p "$password" '[{email: $e, password: $p, passwordConfirmation: $p, inviteCode: $p}]')"

  code=$(probe "/?probe=B${run_id}&q=${sqli}" "text/plain;charset=UTF-8" "$array_body" "abc123")
  [ "$code" = 403 ] || fail "probe B" "$code" "body"

  local n=0 form marker type
  for form in $(forms "/api/core/auth/login"); do
    if [ "$form" = "/api/core/auth/login" ]; then continue; fi
    n=$((n + 1))
    marker="F${n}${run_id}"
    code=$(probe "${form}?probe=${marker}&q=${sqli}" "application/json" "$login_body")
    [ "$code" = 403 ] || fail "probe ${marker} ${form}" "$code" "body"
    markers="${markers} ${marker}"
  done

  code=$(probe "/api/core/auth//refresh?probe=R${run_id}&q=${sqli}" "application/json" "$(jq -nc --arg r "$token" '{refreshToken: $r}')")
  [ "$code" = 403 ] || fail "probe R${run_id}" "$code" "body"
  markers="${markers} R${run_id}"

  code=$(probe "/api/core/auth/x/../login?probe=T${run_id}&q=${sqli}" "application/json" "$login_body")
  [ "$code" = 403 ] || fail "probe T${run_id}" "$code" "body"
  markers="${markers} T${run_id}"

  code=$(probe "//api/vms/x?probe=D${run_id}" "text/plain;charset=UTF-8" "_CONF[path]=http://x" "abc123")
  [ "$code" = 403 ] || fail "probe D${run_id}" "$code" "body"
  markers="${markers} D${run_id}"

  n=0
  for type in "${types[@]}"; do
    n=$((n + 1))
    marker="H${n}${run_id}"
    code=$(probe "/api/core/auth/login?probe=${marker}&q=${sqli}" "$type" "$login_body")
    [ "$code" = 403 ] || fail "probe ${marker} ${type}" "$code" "body"
    markers="${markers} ${marker}"
  done

  claim_body=$(jq -nc --arg t "$token" '[{token: $t}]')
  code=$(probe "/welcome?probe=K1${run_id}&q=${sqli}" "text/plain;charset=UTF-8" "$claim_body" "abc123")
  [ "$code" = 403 ] || fail "probe K1${run_id}" "$code" "body"
  markers="${markers} K1${run_id}"

  code=$(probe "/join?probe=K2${run_id}&q=${sqli}" "text/plain;charset=UTF-8" "$claim_body" "abc123")
  [ "$code" = 403 ] || fail "probe K2${run_id}" "$code" "body"
  markers="${markers} K2${run_id}"

  code=$(probe "/login?probe=K3${run_id}&q=${sqli}" "text/plain;charset=UTF-8" "$claim_body" "abc123")
  [ "$code" = 403 ] || fail "probe K3${run_id}" "$code" "body"
  markers="${markers} K3${run_id}"

  local form_body
  form_body=$(form token "$token")
  code=$(probe "/login?probe=U1${run_id}&q=${sqli}" "application/x-www-form-urlencoded" "$form_body")
  [ "$code" = 403 ] || fail "probe U1${run_id}" "$code" "body"
  markers="${markers} U1${run_id}"

  form_body=$(form email "$email" password "$password")
  code=$(probe "/login?probe=P1${run_id}&q=${sqli}" "application/x-www-form-urlencoded" "$form_body")
  [ "$code" = 403 ] || fail "probe P1${run_id}" "$code" "body"
  markers="${markers} P1${run_id}"

  form_body=$(form email "$email" password "$java_password" passwordConfirmation "$java_password" inviteCode "$token")
  code=$(probe "/register?probe=P2${run_id}&q=${sqli}" "application/x-www-form-urlencoded" "$form_body")
  [ "$code" = 403 ] || fail "probe P2${run_id}" "$code" "body"
  markers="${markers} P2${run_id}"

  code=$(get "/join?invite=${qtoken}&probe=W1${run_id}&q=..%2F..%2Fetc%2Fpasswd")
  [ "$code" = 403 ] || fail "get W1${run_id}" "$code" "body"
  markers="${markers} W1${run_id}"

  code=$(get "/welcome?invite=${qtoken}&probe=W2${run_id}&q=_CONF%5Bpath%5D%3Dhttp%3A%2F%2Fevil.test")
  [ "$code" = 403 ] || fail "get W2${run_id}" "$code" "body"
  markers="${markers} W2${run_id}"

  code=$(get "/join/?invite=${qtoken}&probe=W3${run_id}&q=..%2F..%2Fetc%2Fpasswd")
  [ "$code" = 403 ] || fail "get W3${run_id}" "$code" "body"
  markers="${markers} W3${run_id}"

  code=$(get "/welcome/?invite=${qtoken}&probe=W4${run_id}&q=_CONF%5Bpath%5D%3Dhttp%3A%2F%2Fevil.test")
  [ "$code" = 403 ] || fail "get W4${run_id}" "$code" "body"
  markers="${markers} W4${run_id}"

  code=$(get "/join/x?invite=${qtoken}&probe=G6${run_id}&q=${sqli}")
  [ "$code" = 403 ] || fail "get G6${run_id}" "$code" "body"
  markers="${markers} G6${run_id}"

  code=$(get "/welcome?invite=${qtoken}&probe=V1${run_id}&q=${sqli}")
  [ "$code" = 403 ] || fail "get V1${run_id}" "$code" "body"
  markers="${markers} V1${run_id}"

  code=$(get "/join?invite=${qtoken}&probe=V2${run_id}&q=${sqli}")
  [ "$code" = 403 ] || fail "get V2${run_id}" "$code" "body"
  markers="${markers} V2${run_id}"

  local since=$((run_id - 60))
  wait_for_records "$markers" "$since"

  if message_holds "V1${run_id}" "$qtoken" "$since"; then fail "message_holds V1${run_id}" "leak"; fi
  if message_holds "V2${run_id}" "$qtoken" "$since"; then fail "message_holds V2${run_id}" "leak"; fi
  if message_holds "W1${run_id}" "$qtoken" "$since"; then fail "message_holds W1${run_id}" "leak"; fi
  if message_holds "W2${run_id}" "$qtoken" "$since"; then fail "message_holds W2${run_id}" "leak"; fi
  if message_holds "W3${run_id}" "$qtoken" "$since"; then fail "message_holds W3${run_id}" "leak"; fi
  if message_holds "W4${run_id}" "$qtoken" "$since"; then fail "message_holds W4${run_id}" "leak"; fi
  if message_holds "G6${run_id}" "$qtoken" "$since"; then fail "message_holds G6${run_id}" "leak"; fi
  if ! message_holds "G6${run_id}" 942100 "$since"; then fail "message_holds G6${run_id}" "no 942100"; fi

  if lines=$(docker logs --since "$since" "$container" 2>&1 | grep -iF "$sentinel"); then
    echo "$lines"
    fail "sentinel in logs" "leak"
  fi

  code=$(get "/welcome?invite=${qtoken}&probe=S1${run_id}")
  [ "$code" != 403 ] && [ "$code" != 400 ] || fail "get S1${run_id}" "$code" "body"

  code=$(probe "/join?probe=S2${run_id}" "text/plain;charset=UTF-8" "$(jq -nc --arg t "$token" '[{token: $t}]')" "abc123")
  [ "$code" != 403 ] && [ "$code" != 400 ] || fail "probe S2${run_id}" "$code" "body"

  form_body=$(form email "x' OR 1=1 --" password abcdefgh)
  code=$(probe "/login?probe=G1${run_id}" "application/x-www-form-urlencoded" "$form_body")
  [ "$code" = 403 ] || fail "probe G1${run_id}" "$code" "body"

  form_body=$(form token "$qtoken")
  code=$(probe "/api/waf-probe?probe=G2${run_id}" "application/x-www-form-urlencoded" "$form_body")
  [ "$code" = 403 ] || fail "probe G2${run_id}" "$code" "body"

  code=$(probe "//api/waf-probe?probe=G3${run_id}" "application/x-www-form-urlencoded" "$form_body")
  [ "$code" = 403 ] || fail "probe G3${run_id}" "$code" "body"

  code=$(get "/api/waf-probe?invite=${qtoken}&probe=G4${run_id}")
  [ "$code" = 403 ] || fail "get G4${run_id}" "$code" "body"

  code=$(get "//api/waf-probe?invite=${qtoken}&probe=G5${run_id}")
  [ "$code" = 403 ] || fail "get G5${run_id}" "$code" "body"

  code=$(probe "/?probe=C${run_id}" "text/plain;charset=UTF-8" "$array_body" "abc123")
  [ "$code" = 400 ] && [ "$(<"${tmp_body}")" = "Invalid Server Action request." ] || fail "probe C" "$code" "body"
}

probe_method() {
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -X "$method" --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -H "Content-Type: application/json" \
      -H "Origin: $base_url" \
      -d "$body" "$base_url$path" || true
  else
    curl -X "$method" --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' \
      -H "Content-Type: application/json" \
      -H "Origin: $base_url" \
      "$base_url$path" || true
  fi
}

methods() {
  code=$(probe_method "PATCH" "/api/waf-methods" "{}")
  [ "$code" = 404 ] || fail "methods PATCH" "$code" "body"

  code=$(probe_method "PUT" "/api/waf-methods" "{}")
  [ "$code" = 404 ] || fail "methods PUT" "$code" "body"

  code=$(probe_method "DELETE" "/api/waf-methods")
  [ "$code" = 404 ] || fail "methods DELETE" "$code" "body"

  code=$(probe_method "PROPFIND" "/api/waf-methods/PROPFIND${run_id}")
  [ "$code" = 403 ] || fail "methods PROPFIND${run_id}" "$code" "body"

  code=$(probe_method "LETE" "/api/waf-methods/LETE${run_id}")
  [ "$code" = 403 ] || fail "methods LETE${run_id}" "$code" "body"

  local since=$((run_id - 60))
  wait_for_records "PROPFIND${run_id}" "$since"
  wait_for_records "LETE${run_id}" "$since"

  local marker
  for marker in "PROPFIND${run_id}" "LETE${run_id}"; do
    if ! message_holds "${marker}" '"ruleId":"1012"' "$since"; then fail "message_holds ${marker}" 'no "ruleId":"1012"'; fi
  done
}

paranoia() {
  local marker code
  marker="CAN${run_id}"
  code=$(curl --path-as-is --cacert "$ca_file" -s -o "$tmp_body" -w '%{http_code}' "$base_url/?probe=${marker}&q=0x41414141" || true)
  [ "$code" = 403 ] || fail "paranoia ${marker}" "$code"
  local since=$((run_id - 60))
  wait_for_records "${marker}" "$since"
  if ! message_holds "${marker}" 942450 "$since"; then fail "paranoia ${marker}" "no 942450"; fi
}

[ $# -ge 3 ] || usage

base_url="$2"
run_id="$3"
container=${4:-"agora-nginx-1"}
ca_file=${CURL_CA:-infra/certs/cert.pem}
sentinel="S${run_id}x"
cookies="session=${sentinel}; back=/a/../b"
tmp_body=$(mktemp)
email="smoke-${run_id}@example.com"
password="${sentinel}x' OR 1=1 --"
token=""
printf -v token '7--%s%027dA' "$sentinel" 0
qtoken=""
printf -v qtoken '7--%s%027dA' "Q${run_id}y" 0
java_password="${sentinel}java.lang.Runtime"
types=($'application/json\t;charset=utf-8' "application/json ; charset=utf-8")
access_token=""
logged_in=""
erased=""

trap cleanup EXIT

case "$1" in
passwords) passwords ;;
leaks) leaks ;;
methods) methods ;;
paranoia) paranoia ;;
*) usage ;;
esac

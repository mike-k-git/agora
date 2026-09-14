#!/bin/bash

# Checks one vms receipt. Pass the receipt as JSON in $1.
#
# Two checks run offline. The inclusion path folds to `sealed_root`. The
# twelve decision scalars rebuild the digest that the receipt publishes as
# `signed_decision.primitive`.
#
# That two checks prove that the ballot is in the sealed tree. They prove
# that the published digest covers the published scalars. They do not prove
# who signed. This script has no secp256k1. A receipt whose scalars and digest
# were both rewritten therefore passes offline. Use verifier.py for the signature.
#
# Give an RPC url in $2, the anchor contract address in $3 and the chain id in $4.
# The script then compares the rebuilt digest to the write-once slot. A forger
# cannot satisfy that check. Obtain the address from the operator. Never take
# the address from the receipt.
#
# Usage: bash verifier.sh "$(cat receipt.json)" [rpc_url contract_address chain_id]

set -euo pipefail

# unit_id + salt
commitment() {
  {
    printf '%s' "$1"
    printf '%s' "$2" | xxd -r -p
  } | sha256sum | cut -d' ' -f1
}

# \x00 + motion_id + commitment + choice + weight
rebuild_leaf() {
  {
    printf '%s' 00 | xxd -r -p
    printf '%s' "$1"
    printf '%s' "$2" | xxd -r -p
    printf '%s' "$3"
    printf '%s' "$4"
  } | sha256sum | cut -d' ' -f1
}

# \x01 + left + right
node() {
  {
    printf '%s' 01 | xxd -r -p
    printf '%s' "$1" | xxd -r -p
    printf '%s' "$2" | xxd -r -p
  } | sha256sum | cut -d' ' -f1
}

validate_decimal() {
  local input="$1"

  if [[ ! "$input" =~ ^[0-9]+\.[0-9]{4}$ ]]; then
    echo "input must have exactly 4 fractional digits (e.g., 123.4567)" >&2
    return 1
  fi

  local fixed_int="${input//./}"
  fixed_int="${fixed_int#"${fixed_int%%[!0]*}"}"
  fixed_int="${fixed_int:-0}"

  # bash arithmetic is signed 64-bit. The ceiling is therefore a digit count.
  # 19 digits is under 2^64, and above anything that numeric(18,4) holds.
  if [[ ${#fixed_int} -gt 19 ]]; then
    echo "scaled value is wider than 19 digits" >&2
    return 1
  fi

  echo "$fixed_int"
}

word() {
  printf '%-64s' "$(printf '%s' "$1" | xxd -p)" | tr ' ' '0'
}

digest() {
  {
    printf '%-64s' "${1//-/}" | tr ' ' '0'
    printf '%064x' "1"
    printf '%064x' "$2"
    printf '%s' "$3"
    printf '%s' "$4"
    printf '%064x' "$5"
    printf '%s' "$(word "$6")"
    printf '%064x' "$7"
    printf '%064x' "$8"
    printf '%064x' "$9"
    printf '%064x' "${10}"
    printf '%s' "$(word "${11}")"
  } | xxd -r -p | sha256sum | cut -d' ' -f1
}

read_slot_data() {
  {
    printf "0x4a50fef1"
    printf '%-64s' "${1//-/}" | tr ' ' '0'
    printf '%064x' "1"
  }
}

if [[ $# -lt 1 || -z "$1" ]]; then
  echo "receipt is empty" >&2
  exit 1
fi

motion_id="" unit_id="" choice="" weight="" salt="" leaf_index="" leaf_count=""
primitive="" preimage_version="" sealed_root="" roster_root="" threshold=""
quorum_basis="" quorum_threshold="" tally_yes="" tally_no="" quorum_met="" outcome=""

required_vars=(
  motion_id unit_id choice weight salt leaf_index leaf_count primitive
  preimage_version sealed_root roster_root threshold quorum_basis
  quorum_threshold tally_yes tally_no quorum_met outcome
)

fields=()
while IFS= read -r line; do fields+=("$line"); done < <(jq -r '[.motion_id, .unit_id, .choice, .weight, .salt, .leaf_index, .leaf_count, .signed_decision.primitive, .signed_decision.preimage_version, .sealed_root, .roster_root, .threshold, .quorum_basis, .quorum_threshold, .tally_yes, .tally_no, (if .quorum_met then 1 else 0 end), .outcome] | map(if . == null then "" else . end) | .[]' <<<"$1" 2>/dev/null)
[[ ${#fields[@]} -eq ${#required_vars[@]} ]] || {
  echo "receipt is not a JSON object" >&2
  exit 1
}
for i in "${!required_vars[@]}"; do printf -v "${required_vars[$i]}" '%s' "${fields[$i]}"; done

missing=0
for var in "${required_vars[@]}"; do
  if [[ -z "${!var}" ]]; then
    echo "'$var' is empty" >&2
    missing=1
  fi
done

if [[ $missing -eq 1 ]]; then
  exit 1
fi

if ! jq -e '(.quorum_met|type) == "boolean"' <<<"$1" >/dev/null 2>&1; then
  echo "'quorum_met' is not a boolean" >&2
  exit 1
fi

for n in "$leaf_index" "$leaf_count"; do
  case "$n" in '' | *[!0-9]*)
    echo "malformed leaf index or count" >&2
    exit 1
    ;;
  esac
done

if [[ "$leaf_index" -ge "$leaf_count" ]]; then
  echo "leaf index is >= leaf count" >&2
  exit 1
fi

case "$preimage_version" in
'' | *[!0-9]* | 0?*)
  echo "malformed preimage version" >&2
  exit 1
  ;;
esac

if [ "${#preimage_version}" -gt 5 ]; then
  echo "preimage version exceeds maximum length" >&2
  exit 1
fi

if [ "$preimage_version" -gt 65535 ]; then
  echo "preimage version out of range" >&2
  exit 1
fi

case "$choice" in
yes | no | withdrawn) ;;
*)
  echo "malformed choice" >&2
  exit 1
  ;;
esac

case "$quorum_basis" in
weight | headcount) ;;
*)
  echo "malformed quorum basis" >&2
  exit 1
  ;;
esac

case "$outcome" in
passed | failed | no_quorum) ;;
*)
  echo "malformed quorum basis" >&2
  exit 1
  ;;
esac

threshold=$(validate_decimal "$threshold") || exit 1
quorum_threshold=$(validate_decimal "$quorum_threshold") || exit 1
tally_yes=$(validate_decimal "$tally_yes") || exit 1
tally_no=$(validate_decimal "$tally_no") || exit 1
validate_decimal "$weight" >/dev/null || exit 1

for h in "$roster_root" "$sealed_root" "$primitive"; do
  [[ "$h" =~ ^[0-9a-f]{64}$ ]] || {
    echo "malformed hex digest" >&2
    exit 1
  }
done

local_digest="$(digest "$motion_id" "$preimage_version" "$roster_root" "$sealed_root" "$threshold" "$quorum_basis" "$quorum_threshold" "$tally_yes" "$tally_no" "$quorum_met" "$outcome")"

rpc=${2:-}
contract=${3:-}
chain_id=${4:-}

chain_vars=0
chain=false

for v in "$rpc" "$contract" "$chain_id"; do
  if [[ -n "$v" ]]; then
    chain_vars=$((chain_vars + 1))
  fi
done

if [[ "$chain_vars" -ne 0 && "$chain_vars" -ne 3 ]]; then
  echo "--rpc, --contract and --chain-id must be provided together" >&2
  exit 1
fi

if [[ "$chain_vars" -eq 3 ]]; then
  chain=true
fi

if ! jq -e '(.merkle_path|type) == "array"' <<<"$1" >/dev/null 2>&1; then
  echo "'merkle_path' is not an array" >&2
  exit 1
fi

merkle_path=()
while IFS= read -r line; do
  merkle_path+=("$line")
done < <(jq -r '.merkle_path[]' <<<"$1" 2>/dev/null)

for h in ${merkle_path[@]+"${merkle_path[@]}"}; do
  [[ "$h" =~ ^[0-9a-f]{64}$ ]] || {
    echo "malformed merkle path element" >&2
    exit 1
  }
done

c="$(commitment "$unit_id" "$salt")"

leaf="$(rebuild_leaf "$motion_id" "$c" "$choice" "$weight")"

i=0
while [[ $leaf_count -gt 1 ]]; do
  sibling="$((leaf_index ^ 1))"
  if [[ $sibling -eq $leaf_count ]]; then
    leaf_index="$((leaf_index / 2))"
    leaf_count="$(((leaf_count + 1) / 2))"
    continue
  fi
  if [[ "$i" -ge "${#merkle_path[@]}" ]]; then
    echo "merkle path length does not match the tree" >&2
    exit 1
  fi

  if [[ "$((leaf_index % 2))" -eq 0 ]]; then
    leaf="$(node "$leaf" "${merkle_path[$i]}")"
    i="$((i + 1))"
  else
    leaf="$(node "${merkle_path[$i]}" "$leaf")"
    i="$((i + 1))"
  fi
  leaf_index="$((leaf_index / 2))"
  leaf_count="$(((leaf_count + 1) / 2))"
done

if [[ "$i" != "${#merkle_path[@]}" ]]; then
  echo "merkle path length does not match the tree" >&2
  exit 1
fi

if [[ $leaf != "$sealed_root" ]]; then
  >&2 echo "sealed root mismatch"
  exit 1
fi

if [[ $local_digest != "$primitive" ]]; then
  >&2 echo "digest mismatch"
  exit 1
fi

if "$chain"; then
  case "$chain_id" in
  '' | *[!0-9]* | 0?*)
    echo "malformed chain_id" >&2
    exit 1
    ;;
  esac

  if [ "${#chain_id}" -gt 18 ]; then
    echo "chain_id exceeds maximum length" >&2
    exit 1
  fi

  payload=$(jq -nc \
    '{jsonrpc: "2.0", id: 1, method: "eth_chainId", params: []}')

  if ! response=$(curl -sS -X POST -H "Content-Type: application/json" --data "$payload" "$rpc"); then
    echo "curl request failed" >&2
    exit 1
  fi

  if err=$(jq -e -c '.error' <<<"$response" 2>/dev/null); then
    echo "rpc error: $err" >&2
    exit 1
  fi

  result=$(jq -r '.result // empty' <<<"$response" 2>/dev/null) || result=""

  if [[ -z "$result" ]]; then
    echo "no result in the rpc response" >&2
    exit 1
  fi

  if [[ ! "$result" =~ ^0x[0-9a-fA-F]{1,16}$ ]]; then
    echo "rpc returned an unexpected value" >&2
    exit 1
  fi

  if [[ $((result)) -ne "$chain_id" ]]; then
    echo "chain id mismatch" >&2
    exit 1
  fi
  data_hex=$(read_slot_data "$motion_id")

  payload=$(jq -nc \
    --arg to "$contract" \
    --arg data "$data_hex" \
    '{jsonrpc: "2.0", id: 1, method: "eth_call", params: [{to: $to, data: $data}, "latest"]}')

  if ! response=$(curl -sS -X POST -H "Content-Type: application/json" --data "$payload" "$rpc"); then
    echo "curl request failed" >&2
    exit 1
  fi

  if err=$(jq -e -c '.error' <<<"$response" 2>/dev/null); then
    echo "rpc error: $err" >&2
    exit 1
  fi

  result=$(jq -r '.result // empty' <<<"$response" 2>/dev/null) || result=""

  if [[ -z "$result" ]]; then
    echo "no result in the rpc response" >&2
    exit 1
  fi

  if [[ "$result" == "0x" ]]; then
    echo "no contract at this address" >&2
    exit 1
  fi

  if [[ ! "$result" =~ ^0x[0-9a-fA-F]{64}$ ]]; then
    echo "rpc returned an unexpected value" >&2
    exit 1
  fi

  result="${result:2}"

  if [[ "$result" == $(printf '%064x' 0) ]]; then
    echo "motion never sealed" >&2
    exit 1
  fi

  if [[ "$result" != "$local_digest" ]]; then
    echo "commitment mismatch" >&2
    exit 1
  fi

  echo "sealed root, digest and on-chain commitment are verified"
  exit 0
fi

echo "sealed root and digest are verified"
exit 0

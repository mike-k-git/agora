#!/bin/sh
# Run from the Agora repository root. Extra arguments are Compose options.
set -eu

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
mode=${1:-}
case "$mode" in config|live) shift ;; *) fail "Usage: sh fuji-rehearsal/preflight.sh config|live [Compose options]";; esac
for cmd in docker jq git; do command -v "$cmd" >/dev/null || fail "$cmd is required"; done

case "${COMPOSE_PROJECT_NAME:-}" in
  ''|agora) fail "Export a dedicated COMPOSE_PROJECT_NAME for the rehearsal";;
esac

assets=fuji-rehearsal
[ -f docker-compose.base.yml ] && [ -f .env.prod ] || fail "Run from the Agora repository root with rehearsal .env.prod"
FUJI_REHEARSAL_PROFILE_JSON=$(jq -ce . "$assets/core-profile.json") || fail "Invalid rehearsal profile JSON"
export FUJI_REHEARSAL_PROFILE_JSON
set -- -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod "$@" -f "$assets/compose.fuji-rehearsal.yml"
compose() { docker compose "$@"; }

# Pipe the rendered configuration directly to jq. It can contain secrets.
compose "$@" config --format json | jq -e --arg project "$COMPOSE_PROJECT_NAME" --argjson profile "$FUJI_REHEARSAL_PROFILE_JSON" '
  .services["core-backend"].environment as $c |
  .services.vms.environment as $v |
  .services["vms-preflight"].environment as $p |
  .name == $project and any(.networks[]; .name == "agora-network") and
  ($c.CORE_VOTING_PROFILE_JSON | fromjson) == $profile and
  $c.CORE_VOTING_ENABLED == "true" and $c.VMS_URL == "http://vms:8000" and
  $c.CORE_VOTING_RPC_URL == "https://api.avax-test.network/ext/bc/C/rpc" and
  $c.CORE_VOTING_RPC_URL == $v.RPC_URL and $v.RPC_URL == $p.RPC_URL and
  ($profile.chain.chainId | tostring) == $v.CHAIN_ID and
  $profile.chain.contractAddress == $v.ANCHOR_CONTRACT_ADDRESS and
  $v.ANCHOR_CONTRACT_ADDRESS == $p.ANCHOR_CONTRACT_ADDRESS and
  $v.ANCHOR_DEPLOY_BLOCK == "60853953"
' >/dev/null || fail "Rendered project, network or Fuji settings disagree"
# Agora projects share a fixed Docker network and therefore service aliases.
members=$(docker ps --filter network=agora-network \
  --format '{{.Names}} {{.Label "com.docker.compose.project"}}') || fail "Cannot inspect running containers on agora-network"
while read -r container project; do
  [ -n "$container" ] || continue
  [ "$project" = "$COMPOSE_PROJECT_NAME" ] ||
    fail "Stop the other stack on agora-network before rehearsal ($container)"
done <<MEMBERS
$members
MEMBERS
printf 'PASS: rendered Fuji settings match and agora-network has no running containers from other projects\n'
[ "$mode" = live ] || exit 0

# Verify the project has one healthy Core and one healthy VMS, and identify the images.
for service in core-backend vms core-frontend; do
  ids=$(compose "$@" ps --status running -q "$service") || fail "Cannot list $service"
  case "$ids" in ''|*'
'*) fail "Expected one running $service container in this Compose project";; esac
  if [ "$service" != core-frontend ]; then
    [ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$ids")" = healthy ] ||
      fail "$service is not healthy"
  fi
  printf '%s image: %s\n' "$service" "$(docker inspect --format '{{.Image}}' "$ids")"
done
printf 'Checkout: %s\n' "$(git rev-parse HEAD)"
vms/scripts/revision.sh check || fail "Cannot verify the running VMS revision"

# Compare public-key fingerprints only. Private material stays in Core.
core_keys=$(compose "$@" exec -T core-backend sh /usr/local/bin/with-secrets.sh node -e '
const {createPublicKey,createHash}=require("node:crypto");
try {
  for (const role of ["SERVICE","USER"]) {
    const key=createPublicKey(Buffer.from(process.env["VMS_"+role+"_PRIVATE_KEY_BASE64"],"base64"));
    if(key.asymmetricKeyType!=="ec" || key.asymmetricKeyDetails.namedCurve!=="prime256v1") throw Error();
    console.log(createHash("sha256").update(key.export({type:"spki",format:"der"})).digest("hex"));
  }
} catch { process.exit(1); }
') || fail "Core signing keys are unavailable or invalid"
vms_keys=$(compose "$@" exec -T vms python - <<'PY'
import hashlib, os
from pathlib import Path
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_pem_public_key
for role in ("SERVICE", "USER"):
    key = load_pem_public_key(Path(os.environ[f"{role}_TOKEN__PUBLIC_KEY_FILE"]).read_bytes())
    print(hashlib.sha256(key.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)).hexdigest())
PY
) || fail "VMS verification keys are unavailable or invalid"
[ "$core_keys" = "$vms_keys" ] || fail "Core signing keys do not match VMS verification keys"
[ "$(printf '%s\n' "$core_keys" | sort -u | wc -l | tr -d ' ')" = 2 ] || fail "Core signing roles must use distinct keys"
printf 'PASS: Core signing keys match VMS verification keys\n'

# Read only from Fuji, using Core's network and settings.
compose "$@" exec -T core-backend node - "$FUJI_REHEARSAL_PROFILE_JSON" <<'JS' || fail "Core Fuji or readiness check failed"
const assert = require("node:assert/strict");
const expected = JSON.parse(process.argv[2]);
const rpc = process.env.CORE_VOTING_RPC_URL;
async function call(method, params) {
  const response = await fetch(rpc, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params}),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error(method);
  const reply = await response.json();
  if (reply.error || reply.result == null) throw Error(method);
  return reply.result;
}
(async () => {
  assert.equal(process.env.CORE_VOTING_ENABLED, "true");
  assert.deepEqual(JSON.parse(process.env.CORE_VOTING_PROFILE_JSON), expected);
  assert.equal(rpc, "https://api.avax-test.network/ext/bc/C/rpc");
  assert.equal(process.env.VMS_URL, "http://vms:8000");
  const health = await fetch(new URL("/health", process.env.VMS_URL), {signal: AbortSignal.timeout(5000)});
  assert.ok(health.ok);
  const {chainId, contractAddress, writerAddress} = expected.chain;
  assert.equal(Number(await call("eth_chainId", [])), chainId);
  const block = await call("eth_getBlockByNumber", ["finalized", false]);
  assert.ok(BigInt(block.number) >= 60853953n);
  assert.match(await call("eth_getCode", [contractAddress, block.number]), /^0x(?:[0-9a-f]{2})+$/i);
  const writer = await call("eth_call", [{to: contractAddress, data: "0x453a2abc"}, block.number]);
  assert.equal(writer.toLowerCase(), "0x" + "0".repeat(24) + writerAddress.slice(2).toLowerCase());
  console.log("PASS: Core can reach VMS and read Fuji contract and writer at finalized block " + BigInt(block.number));
})().catch(() => { process.exitCode = 1; });
JS

# Validate the effective VMS config and derive the wallet address inside VMS.
compose "$@" exec -T vms sh /usr/local/bin/with-secrets.sh python - <<'PY' || fail "VMS runtime settings or wallet do not match the rehearsal"
import os
from eth_account import Account
try:
    valid = (
        os.environ["CHAIN_ID"] == "43113"
        and os.environ["ANCHOR_DEPLOY_BLOCK"] == "60853953"
        and os.environ["RPC_URL"] == "https://api.avax-test.network/ext/bc/C/rpc"
        and os.environ["ANCHOR_CONTRACT_ADDRESS"].lower() == "0x1e456a8b089bd79966ba03afe3f8f50eb9e1e056"
        and Account.from_key(os.environ["ANCHOR_WALLET_PRIVATE_KEY"]).address.lower()
            == "0x575f6c40c71c5761a653377712fa8bbbfb970eb0"
    )
except Exception:
    valid = False
if not valid:
    raise SystemExit(1)
PY
printf 'PASS: VMS runtime configuration and Vault wallet match the rehearsal writer\n'

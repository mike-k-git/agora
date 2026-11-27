# Core Fuji evaluation profile

The [school-PC preflight on #386](https://github.com/mike-k-git/agora/pull/386#issuecomment-7104115468) verified Fuji chain `43113`, the evaluation contract and writer in [core-profile.json](core-profile.json), and deployment block `57930142`. The public address derived from the VMS wallet in Vault matched the contract's `writer()`. The Core profile uses the rehearsal timing and delivery budgets.

The [Compose override](compose.fuji-evaluation.yml) gives Core, VMS and VMS preflight the same Fuji RPC. VMS and its preflight use the evaluation contract. Core uses the Compose service URL `http://vms:8000`. Vault supplies the wallet key and signing keys.

## Render the configuration

From the repository root, use the evaluation project's local production environment file. If the school PC needs a Compose override of its own, insert that file immediately before `compose.fuji-evaluation.yml`. This command renders Compose without starting services and prints only the selected public settings.

```sh
export COMPOSE_PROJECT_NAME=agora-fuji-evaluation
FUJI_EVALUATION_PROFILE_JSON=$(jq -ce . fuji-evaluation/core-profile.json)
export FUJI_EVALUATION_PROFILE_JSON

docker compose --env-file .env.prod \
  -f docker-compose.base.yml -f docker-compose.prod.yml \
  -f fuji-evaluation/compose.fuji-evaluation.yml config --format json |
  jq '.services as $s | {
    coreChain: ($s["core-backend"].environment.CORE_VOTING_PROFILE_JSON | fromjson | .chain),
    coreRpc: $s["core-backend"].environment.CORE_VOTING_RPC_URL,
    coreVoting: $s["core-backend"].environment.CORE_VOTING_ENABLED,
    erasureDelivery: $s["core-backend"].environment.ERASURE_DELIVERY_ENABLED,
    vmsChain: $s.vms.environment.CHAIN_ID,
    vmsRpc: $s.vms.environment.RPC_URL,
    vmsContract: $s.vms.environment.ANCHOR_CONTRACT_ADDRESS,
    vmsDeployBlock: $s.vms.environment.ANCHOR_DEPLOY_BLOCK,
    preflightRpc: $s["vms-preflight"].environment.RPC_URL,
    preflightContract: $s["vms-preflight"].environment.ANCHOR_CONTRACT_ADDRESS
  }'
```

The rendered `coreVoting` and `erasureDelivery` values are both `"false"`. Evaluation activation is pending. Deployed erasure acceptance under [#195](https://github.com/mike-k-git/agora/issues/195) still requires the running VMS revision and confirmation that its dedicated erasure verifier matches Core's signer.

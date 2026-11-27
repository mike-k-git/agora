# Core Fuji evaluation profile

The [school-PC preflight on #386](https://github.com/mike-k-git/agora/pull/386#issuecomment-7104115468) verified Fuji chain `43113`, the evaluation contract and writer in [core-profile.json](core-profile.json), and deployment block `57930142`. The public address derived from the VMS wallet in Vault matched the contract's `writer()`. The Core profile uses the rehearsal timing and delivery budgets.

[prod.env](prod.env) holds the public Fuji values: the RPC, the chain, the contract, the writer and the deployment block. The operator removes the five lines with these names from `.env.prod`, then appends this file. `docker-compose.prod.yml` reads the values from `.env.prod`. It gives Core, VMS and VMS preflight the same Fuji RPC, and it builds the chain block of the Core profile.

VMS and its preflight use the evaluation contract. Core uses the Compose service URL `http://vms:8000`. Vault supplies the wallet key and signing keys.

## Render the configuration

From the repository root, use the evaluation project's local production environment file. This command renders Compose without starting services and prints only the selected public settings.

```sh
docker compose --env-file .env.prod \
  -f docker-compose.base.yml -f docker-compose.prod.yml config --format json |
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

This command compares the rendered Core profile with [core-profile.json](core-profile.json). `diff` does not print a line when the two are equal.

```sh
diff <(docker compose --env-file .env.prod \
    -f docker-compose.base.yml -f docker-compose.prod.yml config --format json |
    jq -S '.services["core-backend"].environment.CORE_VOTING_PROFILE_JSON | fromjson') \
  <(jq -S . fuji-evaluation/core-profile.json)
```

The rendered `coreVoting` value is `"true"`. The `erasureDelivery` value is `"false"`. Deployed erasure acceptance under [#195](https://github.com/mike-k-git/agora/issues/195) still requires the running VMS revision and confirmation that its dedicated erasure verifier matches Core's signer.

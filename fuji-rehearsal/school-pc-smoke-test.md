# School-PC Fuji rehearsal

Use one disposable building, two units with separate owner accounts, an admin and one motion. Allow at least 30 minutes between opening and closing. Record the exact Core, VMS and frontend revisions.

## Confirmed profile

- Fuji chain `43113`, contract `0x1E456a8B089Bd79966Ba03AFe3F8f50Eb9e1e056`, writer `0x575f6c40c71c5761a653377712fa8bbbfb970eb0`, deployment block `60853953`. Both services use `https://api.avax-test.network/ext/bc/C/rpc`. VMS runs API 0.5.0 from the deployed main commit. Record that commit and the actual internal VMS URL on site.
- [compose.fuji-rehearsal.yml](compose.fuji-rehearsal.yml) enables voting in rehearsal Core and applies the same Fuji RPC and contract to Core, VMS and the VMS preflight. The internal VMS URL uses the repository's Compose service name and port. Vault continues to supply the signing keys and wallet.
- Keep Core’s built-in `fujiAcknowledgementsFinalized: false`. Core checks its own finalized block, writer and digest. An initial empty slot after SEAL can indicate RPC lag. Record the observation and allow normal retry before declaring failure.
- Keep the proposed 45 s OPEN and SEAL budgets. VMS can wait 30 s for a receipt and 15 s for finality, with up to 3 s per RPC call. The 45 s Core budget leaves no margin at those limits. Core can time out first and retry. Mikhail’s #290 measurements were 10.97 s slowest OPEN and 10.38 s slowest successful SEAL. One of five SEALs took 17.6 s and returned 503 after hitting the finality limit and its retry adopted the anchor in 2.6 s. Record timeouts and normal recovery. The 150 s OPEN lease exceeds the 115 s floor. The 130 s SEAL minimum exceeds the 110 s floor and remains below the 180 s lease. Recalculate after any timing change.

## School-PC preflight

- Complete the [#304](https://github.com/mike-k-git/agora/issues/304) rootless setup on the school PC. Put the production HTTP/HTTPS ports and Filebeat paths in the rehearsal `.env.prod`. Use local disk under `/goinfre`, check the rootless Docker data root and quota, and confirm unprivileged ports, redirects, smoke assertions and Filebeat mounts under [#304](https://github.com/mike-k-git/agora/issues/304). Set `PUBLIC_APP_ORIGIN` to the actual browser origin. Initialize and provision a fresh Vault volume where needed.
- Build Core and VMS from the same `make prod` setup so Vault generates matching service and user signing key pairs. Provision the rehearsal wallet through Vault and confirm its public address matches the writer. Use that wallet with this test VMS instance alone.
- Verify the effective Core environment contains the three `CORE_VOTING_*` settings and VMS URL. Confirm migrations, service health and adequate shutdown grace. Verify RPC reachability and the finalized contract/writer read from the school PC before publishing. Keep secrets out of the profile and run evidence.

## Apply the override

From the school-PC repository root, place the rehearsal files under `fuji-rehearsal/`. Use a dedicated rehearsal checkout and project with rehearsal Vault data. Stop every other Agora stack on the Docker daemon before starting the rehearsal. Agora projects share the fixed `agora-network`, so the hostname `vms` can otherwise resolve to another stack and cause Core requests to receive 401. Use a fresh, dedicated project name so Compose creates separate Vault and database volumes. Keep the same project name for startup, preflight and recovery.

```sh
export COMPOSE_PROJECT_NAME=agora-fuji-rehearsal
export FUJI_REHEARSAL_PROFILE_JSON="$(jq -ce . fuji-rehearsal/core-profile.json)"
sh fuji-rehearsal/preflight.sh config
```

After the config preflight, initialize Vault once for a fresh rehearsal project.
Run this in an interactive terminal and store the unseal key and operator password
securely outside the checkout. Then start the stack with the same Compose files.
Use that same override for any later `prod-vms` recovery command.

```sh
make vault-init-prod COMPOSE_PROD='docker-compose.prod.yml -f fuji-rehearsal/compose.fuji-rehearsal.yml'
make prod COMPOSE_PROD='docker-compose.prod.yml -f fuji-rehearsal/compose.fuji-rehearsal.yml'
```

Once Core and VMS are healthy, run the read-only live checks before publishing. Keep both exported variables in the same shell. Use the live checks below for the named rehearsal project. The current `make test-smoke-prod` hardcodes `agora-vault-1`. Refer to the #304 school-PC run for those rootless smoke assertions.

```sh
sh fuji-rehearsal/preflight.sh live
```

The live check records the checkout, image IDs and running VMS revision using `vms/scripts/revision.sh check`. It confirms one running Core, VMS and frontend in the selected Compose project, compares public-key fingerprints inside the services, and reads the Fuji contract and writer from Core. It also checks the VMS Vault wallet address. Confirm that the recorded images were built from the intended revisions and that no other Compose project is using the rehearsal wallet or database.

## Run and record

1. Verify health, chain ID, contract code, writer and RPC access to finalized blocks. Confirm the frontend build includes #353 and that only one Core instance runs the rehearsal scheduler.
2. Publish as admin. Record motion ID and UTC open/close times. Wait for confirmed OPEN, record the anchor transaction and elapsed time, and correlate any timeout or retry in Core and VMS logs by motion ID.
3. Cast as both owners. Have one change, withdraw and cast again. End with both voting yes. Check that an owner receives 403 when voting for the other unit, and that voting after close is refused.
4. Let the scheduler close, SEAL and finalize. Record SEAL timing, transaction hash and finalized block, and compare the terminal result to the two final ballots and frozen weights.
5. Download each owner's private receipt. Verify both in the app and through /verify. Check that one owner cannot download the other's receipt. Record the verdict and linked transaction where shown.
6. Save timestamps, revisions, motion ID, transaction hashes and sanitized log excerpts. Exclude tokens, keys, credential-bearing RPC URLs and resident data. Stop the rehearsal stack after capture. Track removal of the rehearsal verifier entry before evaluation in #354.

Pass when both final ballots count, the finalized result matches the frozen weights, both receipts verify on Fuji, and the access checks hold. Record incomplete steps and their observed failure before attempting a recovery.

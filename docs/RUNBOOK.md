# Evaluation runbook – prod on a school PC

This runbook starts the prod stack on a school PC, from a clean Docker daemon to a seeded stack
with voting on Fuji. Part 1 prepares the machine. Part 2 starts the stack. Part 3 is a later start.

**Measured on a laptop, 27-11-2026:** the chain lines of step 2.2, the render of step 2.4 and the
voting check of step 2.8 (Compose v5.5.1). Compose does not report an unset variable, and the
render gives the values of the table. Also measured there: the first start of step 2.6, the later
start of Part 3, and a start with 15 min between the Vault agents and the services.

**Run on a school PC, 27-11-2026:** the wallet balance of step 2.5, the first start of step 2.6
and the superuser of step 2.9. Also run there: a later start by Part 3, with and without
`make clean` before it. The output was the same as on the laptop.

**Not on record:** the output of the revision check of step 2.8 on that PC. A step that did not
run on a school PC says "Not run".

## Things to bring

- The key of the anchor wallet, writer `0xd5b953d7b4dc5eef1085c087d1ca5a0282a57626`
- A place outside the machine for the new unseal key and the new operator password
- A Kibana password of 12 characters or more
- An email and a password for the superuser account

`vms/verifier.py --signer` rejects the writer address in lowercase. Give it the EIP-55 form,
`0xd5b953d7b4Dc5EEf1085C087D1Ca5A0282A57626`.

## Part 1: the school PC

Run every command of this runbook as the login that runs the evaluation.

### 1.1 Tools

```bash
for t in git make docker jq openssl python3 curl; do command -v "$t" >/dev/null || echo "missing: $t"; done
docker compose version
```

The loop does not print anything. The second command prints a Compose version of 2.17 or later.

### 1.2 A clean Docker daemon

Caution: this block deletes every container, image, volume and build cache of this login. An
earlier stack loses its Vault and its databases.

```bash
docker ps -aq | xargs -r docker rm -f
docker volume ls -q | xargs -r docker volume rm
docker system prune -af --volumes
docker builder prune -af
```

`docker system prune --volumes` removes only anonymous volumes. The second line removes the named
volumes. Check the result:

```bash
docker system df
```

Each `TOTAL` cell shows 0.

### 1.3 The data root and the registry mirror

At a login, the daemon starts before the `daemon.json` of the login applies. The daemon then runs
with the default data root in the home directory. The login also adds a registry mirror. Pulls
through that mirror timed out on 11-11-2026. The home quota is 5 GB, and the images do not fit.
This block sets the data root to the local disk and removes the mirror.

```bash
mkdir -p ~/.config/docker "/goinfre/$USER/docker"
f=~/.config/docker/daemon.json
[ -s "$f" ] || echo '{}' > "$f"
jq --arg root "/goinfre/$USER/docker" '.["data-root"] = $root | del(.["registry-mirrors"])' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
systemctl --user restart docker
```

Check the daemon:

```bash
docker info -f '{{.DockerRootDir}} {{.RegistryConfig.Mirrors}}'
```

The command prints `/goinfre/<login>/docker []`.

Repeat this step after each login. The daemon reads the file only at start.

### 1.4 A clean data root

Run the block of step 1.2 again. The daemon now uses the data root on `/goinfre`. The first run
cleaned the data root that the daemon used before the restart.

### 1.5 The old clone

Caution: this command deletes the old clone with its `.env.prod` and its `infra/keys/prod/`.

```bash
rm -rf "/goinfre/$USER/agora"
```

If `rm` reports `Permission denied`, a container wrote those files. Delete them through a
container. Not run.

```bash
docker run --rm -v "/goinfre/$USER:/w" alpine rm -rf /w/agora
```

### 1.6 The ports and the clock

```bash
ss -ltn | grep -E ':(8081|8443|9443|8025|5601) '
timedatectl show -p NTPSynchronized --value
```

`ss` does not print anything, because the five ports are free. `timedatectl` prints `yes` when the
system clock follows a time server. A wrong clock breaks TLS to the Fuji RPC. The `timedatectl`
line is not run on a school PC.

## Part 2: the prod stack

### 2.1 The clone

Clone on the local disk. The network share `sgoinfre` rejects the uid of the Vault container. The
directory name must be `agora`, because `make test-smoke-prod` reads the containers
`agora-nginx-1` and `agora-vault-1`.

```bash
cd "/goinfre/$USER"
git clone --recurse-submodules <repo URL> agora
cd agora
git log -1 --format='%H %s'
```

Check out the frozen tag when the team has one.

### 2.2 The file `.env.prod`

`make prod` reads only `.env.prod`. The file starts as a copy of `.env.example` without its five
chain lines. The block then appends the public Fuji values and the four lines of a rootless
daemon (`README.md`, "Rootless Docker").
The file does not hold a secret that prod uses. `make vault-init-prod` generates the secrets
inside Vault.

```bash
grep -vE '^(BLOCKCHAIN_RPC_URL|BLOCKCHAIN_CHAIN_ID|ANCHOR_CONTRACT_ADDRESS|ANCHOR_WRITER_ADDRESS|ANCHOR_DEPLOY_BLOCK)=' .env.example > .env.prod
cat fuji-evaluation/prod.env >> .env.prod
grep -cE '^(BLOCKCHAIN_|ANCHOR_(CONTRACT|WRITER|DEPLOY))' .env.prod
printf 'NGINX_HTTP_PORT=8081\nNGINX_HTTPS_PORT=8443\n' >> .env.prod
printf 'DOCKER_CONTAINERS_DIR=%s/containers\n' "$(docker info -f '{{.DockerRootDir}}')" >> .env.prod
printf 'DOCKER_SOCKET=%s/docker.sock\n' "$XDG_RUNTIME_DIR" >> .env.prod
tail -n 4 .env.prod
ls -d "$(docker info -f '{{.DockerRootDir}}')/containers" "$XDG_RUNTIME_DIR/docker.sock"
```

`grep -c` prints 5, because the file holds each chain name one time. `tail` prints the two ports and
two full paths. `ls` prints the same two paths without an error.

Caution: run the block one time. A second run starts from `.env.example` again and removes the
appended lines.

Step 2.4 prints the values that Compose uses.

### 2.3 The certificate

This step does not have a command. `make evaluate` creates `infra/certs/cert.pem` and `key.pem`
for `localhost` and `127.0.0.1` in step 2.6, when both files are missing. It does not replace an
existing pair.

### 2.4 The render

This command does not start a container. It prints the public settings that Compose gives to Core
and VMS.

```bash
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
    preflightContract: $s["vms-preflight"].environment.ANCHOR_CONTRACT_ADDRESS
  }'
```

Compare seven values:

| Key | Value |
| --- | --- |
| `coreVoting` | `"true"` |
| `erasureDelivery` | `"false"` |
| `coreChain.chainId` and `vmsChain` | 43113 |
| `coreChain.contractAddress`, `vmsContract`, `preflightContract` | `0x44B93c194EEa884bf963f19298f5E7F939DCc1B9` |
| `coreChain.writerAddress` | `0xd5b953d7b4dc5eef1085c087d1ca5a0282a57626` |
| `coreRpc` and `vmsRpc` | `https://api.avax-test.network/ext/bc/C/rpc` |
| `vmsDeployBlock` | `"57930142"` |

Compose prints a warning for each variable that `.env.prod` does not set. A warning is a failure.

Caution: an empty contract, writer or RPC value stops Core at its start. Compose does not print a
warning for an empty value. `make evaluate` finds an empty value before it starts Vault (step
2.7). `make prod` does not have that check, and it stops before it starts `vms`.

### 2.5 The wallet balance

The wallet pays one transaction for each OPEN and one for each SEAL. This read also shows that
the school PC reaches the Fuji RPC.

```bash
curl -s -X POST -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getBalance","params":["0xd5b953d7b4dc5eef1085c087d1ca5a0282a57626","latest"]}' \
  https://api.avax-test.network/ext/bc/C/rpc |
  jq -r .result | python3 -c 'import sys; print(int(sys.stdin.read(), 16) / 10**18, "AVAX")'
```

The command prints a balance above 0.

### 2.6 The start

One command initializes Vault and starts the stack.

Caution: only one stack with the evaluation wallet runs at a time. VMS assumes one instance for
each wallet (`vms/app/chain.py`). Two stacks read the same nonce, and the chain accepts only one
transaction for each nonce. Stop every other stack that holds this key before the start. That
includes a check stack on another school PC.

The wallet and the contract keep the transactions of earlier runs. The fresh database does not
hold the motions of those runs. This is the expected state. VMS does not store a nonce. It reads
the nonce from the chain before each transaction, and the first transaction of this stack
continues the sequence of the wallet. VMS reads the events of the contract by motion id, and a new
motion has a new id.

Caution: the target prints the unseal key and the operator password only once. Store both outside
the machine before you answer the first prompt.

```bash
make evaluate
```

The target asks two times, and both prompts come before the build:

1. `Unseal Key (will be hidden):` Paste the unseal key that the target printed.
2. `Vault needs: ANCHOR_WALLET_PRIVATE_KEY KIBANA_ADMIN_PASSWORD` Paste the two lines below, then
   an empty line. The terminal does not show them.

```text
ANCHOR_WALLET_PRIVATE_KEY=0x<64 hex digits>
KIBANA_ADMIN_PASSWORD=<12 characters or more>
```

The target then writes the three public keys to `infra/keys/prod/` and starts the Vault agents.
It does not ask again after the line `-- BUILDING AND STARTING PROD ENVIRONMENT --`. The last
line is `Prod environment running!`.

A first start does not ask for the operator password. Part 3 asks for it at each later start.

Measured on a laptop and run on a school PC, 27-11-2026.

### 2.7 A start that stops

`make evaluate` first reads four settings of `.env.prod`: `BLOCKCHAIN_RPC_URL`,
`BLOCKCHAIN_CHAIN_ID`, `ANCHOR_CONTRACT_ADDRESS` and `ANCHOR_WRITER_ADDRESS`. When one is missing
or blank, the target stops before it starts Vault. The error names the setting and does not print
a value:

```text
 >> ANCHOR_WRITER_ADDRESS is blank in .env.prod. fuji-evaluation/prod.env holds the chain lines of the evaluation (docs/RUNBOOK.md, step 2.2).
```

The same check stops on a line that is not plain `NAME=value`, on a name that the file holds two
times, and on a shell variable with the name of a setting. Each error names the correction. Then
run `make evaluate` again.

`make evaluate` then asks Compose for the same four values. A later line in the form
`NAME: value` replaces a plain line, and Compose does not print a warning. The target stops when
Compose reads another value than the plain line holds. The check does not prove that a value is
correct.

Measured on a laptop: the first check on 28-11-2026, and the Compose check on 29-11-2026. Not run
on a school PC.

When `vms` does not start, Core and nginx stay up, and the target exits with an error. The
error names one of two causes, an RPC that does not answer or a wrong contract address.

When a value in `.env.prod` is wrong, correct it first. Then run `make evaluate` again. It
asks for the operator password of step 2.6. It starts Core and `vms` again, and both read
the corrected value:

```bash
make evaluate
```

Caution: `make prod-vms` does not start Core again. Core keeps the old chain values. With a
wrong value, Core cannot verify the result of a sealed motion.

When the RPC did not answer and `.env.prod` is unchanged, start `vms` again:

```bash
make prod-vms
```

Run on a school PC, 27-11-2026. After a failed `vms-preflight` and a corrected RPC value,
`make evaluate` gave Core the corrected value.

When the target stops without that error, read the Core log:

```bash
docker logs --tail 3 agora-core-backend-1
```

The line `Core backend initialization failed` means that Core rejected its configuration. The
log does not name the cause. Compare the values of step 2.4 first. `make prod` does not have the
check of `make evaluate`, and a blank chain value gives this line there.

When the target stops with "The volume … holds the data of an earlier Vault", a prod database
volume is left from an earlier stack. "Stop and reset" has the full reset.

When a first start stops after it printed the unseal key, do not reset first. "Stop and reset"
has "A first start that stopped".

### 2.8 The checks of the running stack

Voting:

```bash
docker exec agora-core-backend-1 printenv CORE_VOTING_ENABLED
```

The command prints `true`.

The wallet. This command prints only the public address that VMS derives from the key in Vault.

```bash
docker exec agora-vms-1 sh /usr/local/bin/with-secrets.sh python -c 'import os; from eth_account import Account; print(Account.from_key(os.environ["ANCHOR_WALLET_PRIVATE_KEY"]).address.lower())'
```

The command prints `0xd5b953d7b4dc5eef1085c087d1ca5a0282a57626`, the `writer()` of the contract.

The revision:

```bash
vms/scripts/revision.sh check
git rev-parse HEAD
```

The first command prints `/agora-vms-1` and a commit. The second command prints the same commit.

The containers:

```bash
docker ps -a --format 'table {{.Names}}\t{{.Status}}'
```

The services show `Up`. The one-time containers, such as `core-migrate` and `vms-preflight`, show
`Exited (0)`. `Restarting` or another exit code is a failure. `make evaluate` does not wait for
`vms`. A wrong wallet key therefore shows only in this list and in the wallet check.

### 2.9 The superuser

Caution: prod does not have a password reset. Store the superuser password.

```bash
make superuser-create
```

The target asks for an email, then two times for a password of 8 to 128 characters.

### 2.10 The demo data

```bash
make seed-evaluation
```

Type `yes`. The target creates two buildings and seven accounts with the password `12345678`.
`docs/OPERATIONS.md` lists the accounts.

### 2.11 The smoke test

```bash
make test-smoke-prod
```

The target runs 14 steps. The last line is `All prod smoke tests passed!`. Step 14 uses the login
limit of this client for 1 min. Wait 1 min before a login in the browser.

### 2.12 The browser

| Page | Address |
| --- | --- |
| The app | `https://localhost:8443` |
| The receipt check | `https://localhost:8443/verify` |
| Kibana, user `agora_admin` | `https://localhost:5601` |
| Mailpit | `http://localhost:8025` |

The certificate is self-signed. Accept the warning one time for the app and one time for Kibana.
Kibana and Mailpit answer only on this machine. The superuser session is `make superuser`, in a
terminal on this machine.

## Part 3: a later start

After a login or a reboot, the data stays in the volumes on `/goinfre`. Vault starts sealed.

1. Run step 1.3. Do not run step 1.2, because it deletes the data.
2. Start the stack:

```bash
cd "/goinfre/$USER/agora"
make evaluate
```

The target asks `Unseal Key (will be hidden):`, then `Vault operator password:`. Both prompts
come before the build.

3. Run the voting check of step 2.8.

## Access from a second PC

Prod nginx accepts only the hosts `localhost` and `127.0.0.1` (`infra/nginx/nginx.prod.conf`). It
closes a connection with any other host name. The certificate and the mail links also name
`localhost`. A forward on the second PC keeps that name, and the stack does not change. Not run
on the school network.

Find the address of the evaluation PC, on that PC:

```bash
hostname -I
```

Test the port from the second PC. `--resolve` sends the request to the address and keeps the host
name `localhost`.

```bash
curl -sk -o /dev/null -w '%{http_code}\n' --resolve localhost:8443:<address> https://localhost:8443/
```

The command prints `200` when the second PC reaches the port. It prints `000` when a firewall
blocks the port.

**With `200`:** forward the port on the second PC, then open `https://localhost:8443` there.

```bash
socat TCP-LISTEN:8443,bind=127.0.0.1,fork,reuseaddr TCP:<address>:8443
```

**With `000`, or for Kibana and Mailpit:** forward through SSH. Kibana and Mailpit listen only on
the loopback address of the evaluation PC. Only this forward reaches them.

```bash
ssh -N -L 8443:localhost:8443 -L 5601:localhost:5601 -L 8025:localhost:8025 <login>@<address>
```

Both forwards need a free port 8443 on the second PC.

## Logs and status

`make status`, the `make logs-*` targets and the `make psql-*` targets read `.env.dev`. In a clone
without `.env.dev` they stop with `couldn't find env file`. `make health` calls the dev routes,
and prod closes them. Use Docker:

```bash
docker ps --format 'table {{.Names}}\t{{.Status}}'
docker logs --tail 50 agora-core-backend-1
docker logs -f agora-vms-1
```

## A vote that does not move

After the close, the motion page shows `Sealing` until Core stores the result. A healthy SEAL on
Fuji takes about 15 s. Start this section when the page still shows `Sealing` 2 min after the
close. The motion ID is the last part of the page address,
`https://localhost:8443/motions/<motion id>`. Put that ID in place of `<motion id>` in each
command below.

Caution: do not restart `vms-db` while a motion is open or closes. Do not run `make evaluate` or
`make prod-vms` in that time. Both targets create `vms` and `vms-db` again.

A SEAL that reaches VMS without its database gets a 500. Core sends a SEAL again only after one
of four known 503 replies, a connection failure or a timeout. After a 500, Core stores the SEAL
as blocked. The recovery tool of `core/backend/docs/operator-recovery.md` does not send a blocked
SEAL again. The page then shows `Sealing` without an end.

Measured on a laptop dev stack, 29-11-2026: with `vms-db` stopped, VMS returned 500 for a SEAL
and 503 on `/health`. With the database started again, the same SEAL returned 200. Not run: the
blocked state of Core. The dev stack starts Core with voting on (`docker-compose.dev.yml`,
`CORE_VOTING_ENABLED=true`), so it can be run there.

First, save both logs. A new start of the stack creates the containers again without their
earlier lines. The cause of a VMS 500 is in a line without the motion ID:

```bash
docker logs agora-core-backend-1 > ~/core-backend.log 2>&1
docker logs agora-vms-1 > ~/vms.log 2>&1
```

Kibana keeps the lines of each container for 7 days. A new start does not remove them. Open
`https://localhost:5601` and log in as `agora_admin`. In Discover, select the data view
`Agora Logs` and the last 24 hours. Search for the motion ID:

```text
message: "<motion id>"
```

The result holds the lines of Core and the access lines of VMS. The cause of a VMS 500 does not
hold the motion ID. The saved search `Error Logs` shows it at the time of the SEAL.

Read the lines of Core for the motion. Core writes one line for each OPEN that it sends. For each
SEAL attempt, Core writes one line with `seal_prepare`. Core writes one line with `seal` when the
send ends. Each of these lines holds `operation`, `motionId` and `outcome`.

A SEAL `200` gives Core the anchor receipt. Core then reads the tally from VMS, verifies it on the
chain and stores the result. Core writes a result line only when it does not store the result.
Each result line holds `motionId` and `errorCode`:

```bash
docker logs agora-core-backend-1 2>&1 | grep '<motion id>' \
  | grep -e 'Voting provider operation settled' -e 'Result verification will be retried' \
    -e 'Result pass requires operator review'
```

Then read the SEAL command that Core stored. With `pending`, Core sends the SEAL again. With
`delivered`, Core holds the receipt of VMS. With `blocked`, Core does not send the SEAL again.
`last_error_code` holds the code of the last failure:

```bash
docker exec -i agora-core-db-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT status, attempt_count, last_error_code FROM motion_commands
WHERE type = 'seal' AND motion_id = '<motion id>';
SQL
```

Last, read the reply of VMS. VMS logs under the motion ID of Core. VMS writes its log to stderr.
`2>&1` sends that stream to `grep`:

```bash
docker logs agora-vms-1 2>&1 | grep '<motion id>'
```

The access line ends with the status, for example `"POST /motions/<motion id>/seal HTTP/1.1" 500`.

To check the RPC, run the read of step 2.5. When the read reports an error, the RPC does not
answer. Run the read again after 1 min. When the error stays, give the motion ID to the VMS owner.

Take the `outcome` of the last `seal_prepare` or `seal` line of Core. Find it in the first column
of the table below. A code after "with" in the first column is a value of `last_error_code`. With
`documented-retry` and `transport-unknown`, Core sends the SEAL again 10 s or more after it
stores the failure.

Caution: do not restart a container for a row of this table.

| Last outcome of Core | VMS status | Meaning | Action |
| --- | --- | --- | --- |
| `anchor-receipt` on the `seal` line | `200` | VMS sealed and anchored the motion | With `delivered`, read the result lines below. With `pending`, wait 4 min. With `blocked`, stop. Give the motion ID and the `last_error_code` to the Core owner |
| `documented-retry`, with `lock_unavailable` | `503` | VMS did not get the lock of the motion | Wait |
| `documented-retry`, with `anchoring_incomplete` | `503` | The anchor write or the finality wait did not complete | Wait. When the code repeats, check the RPC. Stop every other stack with the wallet of step 2.6 |
| `documented-retry`, with `chain_unavailable` | `503` | A read of the chain failed | Check the RPC |
| `documented-retry`, with `anchor_insufficient_funds` | `503` | The wallet cannot pay for the anchor | Read the balance with step 2.5. Give the balance and the motion ID to the VMS owner |
| `transport-unknown` | any status, or no line | Core did not read a complete reply. The cause is a failed connection, a failed read, or a wait of more than 45 s. VMS can still finish that SEAL without an access line | Wait for the next attempt. When the outcome repeats, run the `docker ps` command of "Logs and status". When `agora-vms-1` does not show `Up`, give the motion ID to the VMS owner. Otherwise check the RPC |
| `operator-required` | `500`, `409`, an unknown `503`, a `200` with an invalid body, or another status | Core stored the SEAL as blocked | Stop. Give the motion ID and the `last_error_code` to the Core owner and to the VMS owner. Show a motion that closed earlier, with its receipt |
| `reconcile-required` | `409` | Core and VMS disagree on the state of the motion. Core stored the SEAL as blocked | Stop. Give the motion ID and the `last_error_code` to the Core owner and to the VMS owner. Show a motion that closed earlier, with its receipt |
| `not-sent`, on the `seal_prepare` or the `seal` line | no line | Core did not send the SEAL and stored it as blocked | Stop. Give the motion ID and the `last_error_code` to the Core owner. Show a motion that closed earlier, with its receipt |
| `prepared` on the `seal_prepare` line, without a later `seal` line | any status, or no line | Core sends the SEAL now or sends it on a later pass. The command stays `pending` | Wait 4 min. When a `seal` line does not follow, give the motion ID to the Core owner |
| no `seal_prepare` line | no line | Core did not start a SEAL, or a later start created the container again | Search the saved logs and Kibana for the motion ID. Without a line there, act on the `status` of the query as in the row `anchor-receipt`. Without a row, or with `attempt_count` 0, give the motion ID to the Core owner |

Caution: do not run step 2.7 while another motion is open or closes. A motion with a `delivered`
SEAL is not at risk. VMS sealed it already. Core reads its result again after the start.

Step 2.7 starts Core again with corrected values. Run it only when a value of the running Core
differs from the table of step 2.4. This command prints the RPC and the chain values of the
running Core:

```bash
docker exec agora-core-backend-1 printenv CORE_VOTING_RPC_URL CORE_VOTING_PROFILE_JSON
```

| Result line | Meaning | Action |
| --- | --- | --- |
| `Result verification will be retried` | Core reads the chain again on a later pass. Core writes this line at most one time each minute for each `errorCode` | With `anchor_not_final_yet`, wait 2 min. With `decision_rpc_unavailable`, check the RPC. When the line repeats, compare the running values with step 2.4 |
| `Result pass requires operator review`, with `tally_transport_failure` or `tally_upstream_failure` | Core did not get the tally from VMS. Core reads the tally again on a later pass | Run the `docker ps` command of "Logs and status". When `agora-vms-1` or `agora-vms-db-1` does not show `Up`, give the motion ID to the VMS owner. When both show `Up` and the line repeats, give the motion ID and the `errorCode` to both owners |
| `Result pass requires operator review`, with `wrong_decision_chain`, `wrong_decision_writer` or `invalid_decision_chain_evidence` | A chain value of Core can be wrong. An unexpected reply of the RPC also gives `invalid_decision_chain_evidence` | Compare the running values with step 2.4. Correct a wrong value with step 2.7. When the values are correct and the line repeats, stop. Give the motion ID and the `errorCode` to the Core owner and to the VMS owner |
| `Result pass requires operator review`, with another `errorCode` | Core did not store the result. Core writes this line again on a later pass | Stop. Give the motion ID and the `errorCode` to the Core owner and to the VMS owner |

`core/backend/docs/operator-recovery.md`, "Check for motions stuck after close", holds the query
for stuck motions and the table of the 503, 409 and 500 replies of VMS.

## Stop and reset

**Stop.** The target removes the containers and keeps the volumes. Part 3 starts the stack again.

```bash
make clean
```

**Full reset.** A new Vault gives new keys. `make evaluate` stops on the public keys of the old
Vault, and it stops beside the database volumes of the old Vault.

1. Run step 1.2.
2. Remove the old public keys:

```bash
rm -rf infra/keys/prod
```

3. Continue at step 2.6. It prints a new unseal key and a new operator password.

**A first start that stopped.** A first start can stop after it printed the key and before the
line `Prod Vault is initialized`. Do not reset first. Run `make evaluate` again. It asks for the
unseal key when Vault is sealed, and then for the operator password of the first run.

- The target ends with `Prod environment running!`. The setup of the first run was complete. The
  target asks for the two secrets of step 2.6 when the first run did not store them.
- The target stops with `The operator login was refused`. The message has three causes: a wrong
  password, a Vault that fails after the target read its status, and a first run that stopped
  before it created the operator login. Run the target again and paste the password again. A
  second stop with that message does not prove the third cause.
- The target stops with `Could not read the role_id`. Vault prints its error in the line above
  that message. One cause is a first run that stopped before it created the last service login.
  Not run with `make evaluate`.
- The target stops with `Vault is sealed or not reachable`, or with `Vault listener did not
  become available within 30 s`. Vault does not answer. The reset below is not for this result.
  Read `docker logs agora-vault-1`. Not run with `make evaluate`.

The reset deletes Vault. It is only for a first start that stopped, with the second or the third
result. Confirm three facts before the reset. A command proves the first two facts, and you state
the third.

Fact 1: Vault answers, and it is not sealed.

```bash
docker exec -e VAULT_CLIENT_TIMEOUT=3s agora-vault-1 vault status
```

The table holds `Initialized` `true` and `Sealed` `false`. With `Sealed` `true`, run `make
evaluate` again and paste the unseal key. An error is an access failure. Do not reset in these two
cases.

Fact 2: only the Vault volume exists.

```bash
docker volume ls -q --filter name=-prod-
```

The command prints only `agora_vault-prod-data`. The filter covers the two database volumes and
the two Elasticsearch volumes. The services of this Vault then never started, and data does not
depend on it.

Caution: when the command prints one more volume, do not remove Vault. That Vault holds the
passwords of the database, and a new Vault generates new ones.

Fact 3: the first `make evaluate` on this Vault stopped before the line `Prod Vault is
initialized`. You pasted the operator password that this start printed, or it did not print one. A
command does not prove this fact. When you have a doubt, do not reset.

```bash
make clean
docker volume rm agora_vault-prod-data
rm -rf infra/keys/prod
make evaluate
```

`make evaluate` then prints a new unseal key and a new operator password, as a first start does.
When the terminal does not show typed text after a stop, run `stty sane`.

Measured on a laptop, 28-11-2026: a stop at the prompt `Vault needs:` with the first result, and
a stop at the first `Unseal Key` prompt with the second result and the reset. Measured on a
laptop, 29-11-2026: the commands of fact 1 and fact 2, after a first start that stopped before
the services started. Not run on a school PC.

**Reset of the data only.** This sequence keeps Vault and its keys. Not run.

Caution: these commands delete the prod databases and the logs.

```bash
docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod down
docker volume rm agora_core-db-prod-data agora_vms-db-prod-data agora_es-prod-data agora_es-prod-snapshots
make evaluate
make superuser-create
make seed-evaluation
```

The anchors of earlier motions stay on Fuji.

## Open points

1. **The frozen tag and the school repository.** The team names both. They decide the URL and the
   checkout of step 2.1.
2. **Erasure delivery (#195).** It stays off. The Core owner and the VMS owner enable it together,
   as a separate step.
3. **A backup RPC.** This runbook has only the public Fuji RPC. A second URL replaces the value
   of `BLOCKCHAIN_RPC_URL` in `.env.prod`. Then `make evaluate` starts Core and `vms` again with the
   new URL (step 2.7).

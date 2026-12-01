# Running it, and what you should see

Two ways to run this app. They show you different things, and picking the wrong
one is the most common reason someone thinks it is broken.

**Read §3 before reporting a bug.** What the app does today is mostly correct
behaviour that looks like breakage.

---

## 1. The demo store — to see the product

No backend, no database, no account.

```sh
cd core/frontend
USE_MOCK_DATA=true npm run dev
```

Open `http://localhost:3000` and sign in with any of the accounts listed on the
sign-in page — `admin@agora.test` / `demo1234` is the administrator.

You get the whole product: dashboard, motions, bylaws, proposals, the resident
directory, notifications, both panels, the building switcher. Data lives in
memory and resets when the server restarts.

**This is a showroom: the right mode for trying a screen before its backend
exists.** New work is written against the real endpoint first, and the store
follows Core's shape, so what you see here is not a promise of what Core serves.

---

## 2. The full stack — to see the integration

First time, see the root `README.md` (`make init`). Then:

```sh
make dev-detach
make seed          # demo buildings and an account per role, password 12345678
```

Then `https://localhost:8443`. Nginx serves the frontend at `/`, Core at
`/api/core/`, VMS at `/api/vms/`. The dev certificate is self-signed,
so `curl` needs `-k`. The system `curl` on macOS fails the TLS 1.3 handshake with
`tlsv1 alert decode error`: add `--tlsv1.2 --tls-max 1.2`.

Check it came up:

```sh
curl -skI https://localhost:8443/         | head -1   # 200
curl -skI https://localhost:8443/login    | head -1   # 200
curl -sk  https://localhost:8443/api/core/health
```

Create an account and sign in:

```sh
curl -k -X POST https://localhost:8443/api/core/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"at-least-8-chars"}'
```

Then sign in with it at `https://localhost:8443/login`.

**A brand-new account lands on a page saying you are not part of a building
yet.** That is correct — see below.

### Check a receipt at /verify

On a sealed motion, you can download an available receipt for a unit if Core
recorded your account’s access for that unit when it froze the voting roster
(`GET /motions/{id}/receipt/{unitId}`). Current membership or administrator
status alone does not grant receipt access. The block below generates a
synthetic receipt directly through VMS against Anvil to refresh the unit-test
fixture.

Do not stop or restart anvil after the block. Anvil starts without `--state`
(`infra/anvil/Dockerfile:7`), so a stop clears the chain and every receipt.
To see "Unable to verify", pause it with `docker compose … pause anvil`.

Paste the block whole: a minted token is valid for four minutes.

```sh
make dev-detach
until curl -sf localhost:8001/health >/dev/null; do sleep 1; done

DC=(docker compose -f docker-compose.base.yml -f docker-compose.dev.yml \
    --env-file .env.example --env-file .env.dev)
mint() { "${DC[@]}" run --rm --no-deps -v ./infra/keys/:/keys:ro vms \
  python scripts/mint_token.py "$@"; }
newid() { uuidgen | tr 'A-Z' 'a-z'; }

MOTION=$(newid); S1=$(newid); S2=$(newid); S3=$(newid); U1=$(newid); U2=$(newid); U3=$(newid)
SERVICE_TOKEN=$(mint service --private-key-file /keys/service_priv.pem)
T1=$(mint user "$S1" --private-key-file /keys/user_priv.pem)
T2=$(mint user "$S2" --private-key-file /keys/user_priv.pem)
T3=$(mint user "$S3" --private-key-file /keys/user_priv.pem)

curl -sS -X POST localhost:8001/motions/open \
  -H "Authorization: Bearer $SERVICE_TOKEN" -H "Content-Type: application/json" \
  -d "{\"id\":\"$MOTION\",\"quorum_basis\":\"headcount\",\"quorum_threshold\":\"0.5\",
      \"threshold\":\"0.5\",\"roster\":[
      {\"user_id\":\"$S1\",\"unit_id\":\"$U1\",\"weight\":\"1\"},
      {\"user_id\":\"$S2\",\"unit_id\":\"$U2\",\"weight\":\"2.5\"},
      {\"user_id\":\"$S3\",\"unit_id\":\"$U3\",\"weight\":\"1\"}]}"; echo

vote() { curl -sS -X POST "localhost:8001/motions/$MOTION/ballots" \
  -H "Authorization: Bearer $1" -H "Content-Type: application/json" \
  -d "{\"choice\":\"$2\",\"unit_id\":\"$3\"}"; echo; }
vote "$T1" yes "$U1"; vote "$T2" yes "$U2"; vote "$T3" no "$U3"

curl -sS -X POST "localhost:8001/motions/$MOTION/seal" -H "Authorization: Bearer $SERVICE_TOKEN"; echo
TX=$(curl -sS "localhost:8001/motions/$MOTION/tally" -H "Authorization: Bearer $SERVICE_TOKEN" \
  | jq -r .anchored_tx)
echo "tx: $TX"

for U in $U1 $U2 $U3; do
  curl -sS "localhost:8001/motions/$MOTION/receipt/$U" -H "Authorization: Bearer $SERVICE_TOKEN"
done | jq -s 'map(select(.leaf_index == 2)) | .[0]' > /tmp/receipt-2.json
jq '{leaf_index, leaf_count, n: (.merkle_path | length), weight, tally_yes, tally_no}' /tmp/receipt-2.json

jq --arg tx "$TX" '{receipt: ., anchored_tx: $tx, chain_id: 31337,
  contract: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
  writer: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"}' /tmp/receipt-2.json \
  > /tmp/verify-receipt.json
```

The block prints `tx:` with 64 hex digits, then `leaf_index` 2, `leaf_count` 3
and `n` 1. Open `https://localhost:8443/verify`, give it `/tmp/verify-receipt.json`,
and the page shows "Counted".

To refresh the unit test fixture, write the last `jq` to
`tests/unit/fixtures/receipt-3-units.json` instead. The new file has a new
digest, so also change `COMMITTED` in `tests/unit/receipt-chain.test.ts`.
Copy the refreshed JSON unchanged to `../backend/tests/fixtures/receipt-3-units.json`
as well; Core's API and database test containers use that copy without the frontend tree.
Run `make receipt-fixture-check` from the repository root to compare the copies.
Both `make test` and `make test-ci` also run this check.

---

## 3. Why you see what you see

### "I signed in and the app is empty"

Working as intended, and it is what a new account is supposed to see.

Agora is organised by building. Every screen — motions, bylaws, residents, the
dashboard — is scoped to one, and rights are held **per building**: you may
administer one and merely live in another.

The frontend learns that from `GET /auth/me`, which reports the account and
every building it may act in. An account that was created a minute ago belongs
to nowhere, so there is no building to show a dashboard for. Rather than render
an app-shaped page with nothing in it, the app sends you to `/welcome`: who you
are signed in as, how to request a building or accept an invitation, and a way
to sign out.

**This is the backend's actual knowledge, made visible.** It used to be where
*every* Core login ended, because `/auth/me` answered `{id, email}`. That is
fixed: a session with units landing here is now a bug, not the current state.

### "So seeding a building into the database will fix it?"

Yes, if you seed it where `/auth/me` looks: a row in `organization_admins`, or a
membership in force with a `unit_id`. The supported way is to be invited — an
administrator creates an invitation for your address, hands you the link, and
you paste it on `/welcome`.

### Once you are in a building

- a unit puts you in the resident panel, an `organization_admins` row in the
  admin one, and most people have exactly one of the two
- the building switcher lists what means something in the panel you are standing
  in, and switching **re-reads your rights from Core** rather than trusting the
  cookie
- an administrator can run the building: add units, invite residents, withdraw
  an invitation, end a tenure
- motion screens run end to end against Core (drafts, publishing, voting,
  sealed results and receipt downloads); motion cancellation by an admin has no
  Core route, so the cancel button is hidden against Core
- bylaws, proposals, search and chat have no Core endpoints and redirect to the
  dashboard on a Core stack (`src/lib/demo-only.ts`); on the live dashboard,
  the active unit / building access and admin building counts come from Core,
  while the governance summary feed runs only in the demo store

---

## 4. Against a real backend

| | |
|---|---|
| Registration, login, sign-out | ✅ |
| Session identity | ✅ name, every building, every unit held in it, admin rights per building |
| Building and panel switching | ✅ rights re-read from Core on each switch |
| Session refresh | ✅ rotates every 15 minutes, invisibly; idle window slides on activity |
| Units directory and unit detail | ✅ assembled from the organization, membership and invite reads |
| Add or delete a unit, invite, withdraw, end a tenure | ✅ |
| Request a building, rename it in organization settings | ✅ |
| Delete an organization | ✅ Core's `DELETE /organizations/{id}` |
| Request status and withdrawal | ✅ signed-in requesters can see their status and rejection reasons after signing back in and withdraw their own pending request |
| Accept an invitation | ✅ from `/welcome`, or from `/join` (Settings → "Join another building"), by link or pasted code |
| Motion drafts, editing, list, publishing | ✅ |
| Voting, results, receipts | ✅ Core runs with voting on in dev and prod |
| Notifications | ✅ a notice for each published motion |
| Profile, account export and erasure | ✅ `GET`/`PATCH /auth/me`, `POST /auth/account-export`, `POST /auth/account-erasure` |
| Dashboard | ✅ live building counts (admin) and unit access (resident); governance summary feed is demo-only |
| Bylaws, proposals, search, chat | ❌ no endpoints exist (hidden against Core) |

One thing to know before you use invitations: **nothing sends the link** —
invitations do not use Core's mail service yet, so the administrator copies it.
Core accepts a claim only from the account whose email is the invited address
(`core/backend/src/modules/invitations/repository.ts`).

### Acceptance checklist

Worth walking once after any change to the session:

1. an account with no buildings lands on `/welcome` and can sign out
2. one building, one unit → dashboard, switcher with a single entry
3. admin of A who lives in B → both panels, active building follows the panel
4. admin with no unit → resident panel unavailable, nothing crashes
5. two units in one building → `Owner · 1B +1`, and two ballots
6. a building with no address renders without an empty line; one with no name
   does not throw
7. a membership revoked between two clicks → a clear refusal on the next switch,
   not a `401`
8. invite → copy link → claim as another account → the unit shows the new holder

---

## 5. Known traps

**Do not run `npm run dev` on the host and the stack at the same time** unless
`docker-compose.dev.yml` still gives the container its own `/app/.next` volume.
Without it both dev servers write one build-state directory, and routes that
plainly exist in the source start answering **404** while `/` keeps working —
with nothing in either log explaining why.

```sh
rm -rf core/frontend/.next
docker restart agora-core-frontend-1
```

**`Export X doesn't exist in target module` after editing a module.** Next's
dev cache lives in the `.next` volume and survives a container restart, so an
export added while the container was cycling can stay invisible. Same recovery:

```sh
docker exec agora-core-frontend-1 sh -c 'rm -rf /app/.next/*'
docker restart agora-core-frontend-1
```

**`Cannot find module` from `tsc` under `.next/types` after switching branch.**
The generated route types are from the other branch. Run `npm run clean`.

**`make dev-detach` stops on the Vault or on `password authentication failed`.**
An older dev setup. The root `README.md` has the Vault steps. A database volume
keeps the password it was created with, so if the migrations refuse it, the
volumes have to go: `make clean-volumes && make vault-init && make dev-detach &&
make seed`. That deletes all dev data.

**`make dev-detach` fails only on Kibana, with Elasticsearch `red`.** Docker's
disk is over 90% full, so Elasticsearch places no index. The app is fine. Free
space with `docker builder prune -f`.

**A save answers "The security filter refused this text".** ModSecurity (OWASP
CRS at paranoia level 2, with free-text exclusions `1020`–`1026` keeping
level-1 checks active) refused patterns such as `<script>`, `onload=` or a
`../` path in the text. It is not an app failure.

**A session cookie outlives a deploy.** It lives up to an idle hour, so a
change to what the session carries leaves an old cookie verifying but useless —
a membership now carries `units[]` rather than one role and unit, so every
cookie issued before that fails validation. The app detects it and asks for one
more sign-in; if you are ever stuck signed-in-but-broken, clear the `session`
cookie.

**`/login` and `/register` redirect you away when you already have a session.**
That is deliberate. If both look "missing", you are signed in — the header menu
has sign-out, and `/welcome` has one too.

---

## 6. Before you commit

```sh
cd core/frontend
npm run check      # lint, typecheck, tests with the 80% coverage gate
npm run build
```

For anything touching the stack, verify through `:8443` rather than a host dev
server — that is the path that was broken in #49 and the one CI exercises.

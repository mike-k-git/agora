# Operations

Procedures for the people who run an Agora server. Commands run from the repository root on the server.

## Superuser: approve an organisation

A new organisation exists only once the superuser approves its request (RFC, D10). The superuser is an ordinary Core account whose id is listed in `SUPERUSER_USER_IDS`; it reviews requests from a terminal on the server, with `make superuser`. There is no review screen.

**How it reaches Core.** In prod, Core is not reachable from outside: nginx sends all public traffic to the frontend. For the superuser, nginx has a second port, 9443, that Docker publishes on the server's loopback address (`127.0.0.1`) only, so it answers on the server itself and nowhere else. It serves just the routes the session needs: sign in, sign out, the current account, list requests, review a request. Core checks the token and the superuser list on every call. To work from another machine, the superuser needs a way onto the server (an SSH session, or later an SSH key limited to a tunnel to that port).

### Once per environment: make an account the superuser

1. The future superuser registers an account on the website, like any user.
2. On the server, they run `make superuser` and sign in with it. The script prints the account id, then stops with "this account is not a superuser".
3. The infra operator puts that id on the existing `SUPERUSER_USER_IDS=` line of `.env.prod` (comma-separated, for more than one; if the name appears twice, the last line wins, so don't add a second one) and restarts Core:

   ```sh
   docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod up -d core-backend
   ```

   Check that Core has it: `docker exec agora-core-backend-1 printenv SUPERUSER_USER_IDS` prints the id.

### Each time: review the pending requests

```sh
make superuser
```

The script asks for the email, then the password (not shown as you type), signs in and lists the pending requests:

```
Signed in as operator@example.com (account id 3f1c…).
1. Residencia Sol — Calle Mayor 1
   requested 2026-10-23T09:12:55.530Z by account 8b2e…

[l]ist, [a]pprove <n>, [r]eject <n>, [q]uit: a 1
Set "Residencia Sol" to APPROVED? [y/N] y
Done: Residencia Sol is APPROVED.
```

## Demo data: buildings and an account per role

`make seed` (dev) and `make seed-evaluation` (prod) fill Core with two buildings, their units, and one account per role, all with the password `12345678`. They run inside the running `core-backend` and write through Core's own services, then sign every account in and check what it sees; any mismatch stops them with an error that names the account. They are safe to run again: what exists is left alone (motions are matched by building and title).

| Account | What it sees |
| --- | --- |
| `admin.sonnenhof@agora.test` | admin of Sonnenhof 12 (units 1A–3B) |
| `owner1.sonnenhof@agora.test` | owner of Sonnenhof 12, 1A |
| `owner2.sonnenhof@agora.test` | owner of Sonnenhof 12, 2A |
| `tenant.sonnenhof@agora.test` | tenant of Sonnenhof 12, 1A |
| `admin.harbour@agora.test` | admin of Harbour Lane 7 (units 1A, 1B) |
| `owner.harbour@agora.test` | owner of Harbour Lane 7, 1A |
| `nobuilding@agora.test` | no building; its request for Lindenhof 3 waits for the superuser |

Motions, all voted by owners (one vote per unit; Sonnenhof's owners hold 1A and 2A, so two units vote):

| Building | Motion | State | Where |
| --- | --- | --- | --- |
| Sonnenhof 12 | Replace the entrance door | draft: the admin edits and publishes it live | dev + prod |
| Sonnenhof 12 | Repaint the stairwell | published, opens in 7 days: residents see it as upcoming; it never opens during a demo | dev + prod |
| Sonnenhof 12 | Install bike racks | closed, passed (2 yes) | dev only |
| Sonnenhof 12 | Replace the lift | closed, failed (2 no) | dev only |
| Sonnenhof 12 | Add solar panels | closed, no quorum (quorum 100 %, 1 of 2 units voted) | dev only |
| Harbour Lane 7 | Roof inspection | draft: Sonnenhof's people don't see it | dev + prod |

The closed motions go through the real flow: the seed inserts them as published with a voting window that ends 2 minutes later (a window must last at least 30 minutes, so it started 28 minutes ago), Core's voting routine opens them, the owners vote through Core's ballot route, and the routine closes, seals on the local Anvil chain and verifies them. The seed waits for that (about 3 minutes), then reads each result and one receipt as a voter. Dev Core runs with voting on (`docker-compose.dev.yml`) for this. The insert switches the database triggers off for one statement. That takes a superuser database role, and Core's role is one in prod as well (Postgres creates it as `CORE_DB_USER`), so what keeps closed motions out of prod is the seed's `NODE_ENV` check: it inserts them only in development, and `make seed-evaluation` says so and goes on. A run stopped while motions are open leaves them half done: the next `make seed` stops and names them; `make seed-reset` starts over. Restarting `anvil` erases the chain under open motions in the same way, and under closed ones: a rerun checks that each closed motion still has the expected outcome, its decision on the chain and the expected result and receipt, and otherwise stops, names the motion and asks for `make seed-reset`. Restarting `anvil` on its own also erases the contract, which only `anvil-deployer` deploys when the stack starts: run `make stop-dev && make dev-detach` first, then `make seed-reset`. Dev and prod run as the same Compose project, so they share containers: run one of them at a time on a machine, and stop it before starting the other. So `make stop-dev` first checks that the running Core is the dev one (`NODE_ENV=development`); otherwise, or when Core is not running, it refuses and stops nothing, and the `make dev-detach` after it does not run. `make stop` stops every container, prod's too. A clock that steps back makes Core refuse a ballot for that long right after a motion opens (measured on a WSL2 laptop: about 0.65 s back every 30 s), so the seed tries a refused ballot again for 2 seconds. The same step can make a SEAL attempt fail; Core takes it again once its 3-minute lease ends, so the seed waits up to 4 minutes after the window closes.

The superuser approves the buildings, so it must exist first: dev creates it at start (`superuser@agora.local`, password `DEV_SUPERUSER_PASSWORD` in `.env.dev`); in prod run `make superuser-create` before `make seed-evaluation`.

```sh
make seed              # dev
make seed-reset        # dev only: deletes Core's database volume, starts Core again, seeds
make prod && make superuser-create && make seed-evaluation   # prod, for the evaluation
```

`make seed-evaluation` asks for `yes`, because anyone who reaches the server can then sign in as these accounts.

- `a <n>` approves request `n`: Core creates the organisation and makes the requester its first administrator.
- `r <n>` rejects it; the script asks for a reason, which the requester sees.
- `l` lists again; `q` quits.

On exit (also with Ctrl-C) the script signs out, which ends the session in Core. A session's access lasts 15 minutes; after that the script stops with "the session has expired" and you start it again.

In dev, Core is already reachable through the dev nginx, so point the script there:

```sh
make superuser SUPERUSER_URL=https://localhost:8443/api/core
```

**Requirements:** `curl` and `jq` on the server, and the stack's certificate at `infra/certs/cert.pem` (the script trusts exactly that certificate; set `SUPERUSER_CACERT` to use another file).

The superuser's sign-in has no second factor: two-factor authentication was dropped (#199, closed as not planned).

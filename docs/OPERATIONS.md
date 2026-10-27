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

- `a <n>` approves request `n`: Core creates the organisation and makes the requester its first administrator.
- `r <n>` rejects it; the script asks for a reason, which the requester sees.
- `l` lists again; `q` quits.

On exit (also with Ctrl-C) the script signs out, which ends the session in Core. A session's access lasts 15 minutes; after that the script stops with "the session has expired" and you start it again.

In dev, Core is already reachable through the dev nginx, so point the script there:

```sh
make superuser SUPERUSER_URL=https://localhost:8443/api/core
```

**Requirements:** `curl` and `jq` on the server, and the stack's certificate at `infra/certs/cert.pem` (the script trusts exactly that certificate; set `SUPERUSER_CACERT` to use another file).

**Not yet:** the superuser's sign-in has no second factor; it gets one with two-factor authentication (#199).

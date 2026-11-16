# Mail service (#183)

Core's account mails go through one module, `src/modules/mail/`. It owns the address limit, the six templates, the links, the SMTP connection and the retries. A route that sends mail makes two calls, `reserve` and `send`, and acts on the result as the tables below say. Account erasure uses it for a post-commit notice. [Account export](account-export.md) uses it for a confirmation after preparing the download. #219 confirmation/reset/invites remain separate work.

In the stack every mail goes to Mailpit, a catcher that delivers nothing and shows each mail on http://127.0.0.1:8025 (dev and prod, on the machine running the stack only). Real delivery needs a real SMTP server and comes with the public server (#204).

## The two calls

```ts
const reserved = mail.reserve(email, "reset-password");   // 1. before creating any link
if (reserved.kind === "reserved") {
  const { token, tokenHash } = issueToken();               // 2. Core's own token, stored as a hash
  await commit(tokenHash);                                 // 3. Core's transaction
  void mail.send(reserved.reservation, { token, expiresAt }); // 4. after the commit, outside every lock
}
return reply.code(202).send(GENERIC_202);                  // same answer in every case
```

1. **`reserve(recipient, purpose)`** checks the address against its budget and, if it passes, returns a reservation. Call it **before** creating a new link: a resend revokes the old link, so a request refused by the limit must not create one, or repeated requests would keep killing a person's valid link. Call it for **every** request, whether or not an account exists, so the limit treats both alike.
2. **`send(reservation, content)`** renders the mail, sends it to the reserved address and retries on its own. It takes the recipient from the reservation, so only an address that passed the limit gets mail. A reservation works once. `send` never throws for SMTP trouble; it throws only on misuse (a reservation used twice or not made by this service).

Content per purpose (`contract.ts`): tokens are the plaintext tokens Core just issued; the module puts them in the link and never stores or logs them.

| Purpose | Content | Link in the mail |
| --- | --- | --- |
| `verify-email` | `token`, `expiresAt` | `<origin>/verify-email#token=…` |
| `reset-password` | `token`, `expiresAt` | `<origin>/reset-password#token=…` |
| `invite-existing-account` | `token`, `expiresAt`, `organizationName` | `<origin>/join#invite=…` |
| `invite-new-address` | `token`, `expiresAt`, `organizationName` | `<origin>/register#invite=…` |
| `export-done` | `exportedAt` | `<origin>/` |
| `account-erased` | `erasedAt` | none |

## What Core does with each `reserve` result

| Result | Public request route (verify, reset) | Admin action (invite, resend invite) | Notice (export done, account erased) |
| --- | --- | --- | --- |
| `reserved` | Create the link, commit, then `send` | Create the invite, commit, then `send` | `send` after the action's commit |
| `limited` (`retryAfterSeconds`) | Create nothing; answer the generic 202 | Create nothing; tell the admin "Too many mails to this address; try again in N minutes" (429 with the wait) | Skip the notice; the action itself goes on |
| `invalid-address` | Cannot happen after the route's own email validation (same rules); if it does, answer the generic 202 | 400, as for any invalid email | Skip the notice |

## What Core does with each `send` outcome

`send` has already retried by the time it returns: each attempt has `MAIL_SEND_TIMEOUT_MS` (10 s), and the waits between attempts are `MAIL_RETRY_DELAYS_MS` (2 s, then 5 s), so a send can take up to 37 s with the defaults. The module logs every attempt (delivery id, purpose, outcome, reason; never the address, the link or the content), so the caller does not log it again.

| Outcome | Reasons | Meaning | Public route | Admin action | Notice |
| --- | --- | --- | --- | --- | --- |
| `accepted` | — | The SMTP server took the mail (not: someone read it) | Nothing to do | Show "Invitation sent" | Nothing to do |
| `retryable` | `connection-failed`, `timeout`, `smtp-temporary` | Not sent; every retry failed the same way | Nothing: the 202 is already sent; the person asks again | Keep the invite; show "The email couldn't be sent" and a Resend button | Nothing; logged |
| `unknown` | `no-final-reply` | The message went out but the server never confirmed; it may or may not arrive. Not retried, to avoid two mails | Nothing | Same as `retryable`: "The email couldn't be confirmed as sent", Resend | Nothing; logged |
| `operator-required` | `smtp-rejected`, `smtp-auth`, `unexpected` | The server refused the mail or the login, or something unforeseen: retrying will not help | Nothing; logged as an error for the operator | Same text as `retryable`; the operator sees the error | Nothing; logged as an error |

Resend is always a new action: a new token, the old one revoked, and a new `reserve` (it counts against the limit) followed by a new `send`.

## Rules for the calling route

- **Public request routes do not wait for `send`.** Answer 202 first and let `send` run (`void mail.send(...)`). Waiting would make the answer slower for an address with an account than for one without, which tells a prober which addresses have accounts.
- **Admin actions wait for `send`** (`await`), so the admin sees the outcome. The request can take up to the 37 s above.
- **Send after the commit, outside every database lock.** If the commit fails, there is no mail. If Core stops between the commit and the send, that one mail is lost and the person or admin asks again (no outbox, agreed 19/10 on #183).
- **Account erased:** read the address before the erasure transaction nulls it, `reserve` before the transaction, `send` after its commit.
- Rendering the mail needs no database access; `send` touches only the SMTP server.

## Account-erasure integration

`POST /auth/account-erasure` remains authenticated and current-password-confirmed,
with the same empty, no-store 204 response. There is no authorization email,
confirmation link, new public API or mail-delivery status in that response.

Core captures credential primitives before awaiting password verification, then
reserves the notice only after verification succeeds and before entering the
erasure transaction. The repository captures the recipient under the exclusive
user lifecycle lock and returns it with the actual erasure timestamp only after
commit. If that recipient differs from the reserved preflight address, Core
skips the notice rather than sending to a stale address. Rollback or a losing
credential race never sends a notice; an unused reservation still consumes its
in-memory budget until expiry.

The recipient is ephemeral: it is not added to the erasure event, delivery
outbox, HTTP response or logs. After commit Core schedules one detached send,
outside database locks, without awaiting SMTP. Missing/invalid/limited addresses,
SMTP outcomes and unexpected notice errors cannot fail the committed erasure.
The existing mail service alone owns safe SMTP retries; Core never replays an
unknown acceptance. Unexpected hook failures produce only a fixed diagnostic,
not a raw exception or recipient.

There is deliberately no mail outbox, resend route or shutdown-drain guarantee.
A crash between commit and send, or shutdown during detached delivery, can lose
the notice. Successful erasure is not proof that SMTP accepted the mail. This
integration does not activate the separate VMS erasure-delivery worker.

## Links and the frontend

Links are built only from `PUBLIC_APP_ORIGIN`, never from a request's Host or Origin header. The verification, reset and invite tokens go after the `#` of the link, which browsers never send to a server, and the page uses them only after the person presses a button, so mail scanners that open links consume nothing (#218).

| Page | State |
| --- | --- |
| `/join#invite=` | Built: fills the invitation code, removes the fragment and waits for the button (`claim-invite-form.tsx`) |
| `/register#invite=` | The register form does not have an invite field yet |
| `/verify-email#token=` | Not built |
| `/reset-password#token=` | Not built |

## Settings

All optional; the defaults reach Mailpit in the stack. Set them in `.env.dev` / `.env.prod`; Compose passes them to Core (`docker-compose.base.yml`), and Core reads and checks them once, at start (`src/config/environment.ts`): restart `core-backend` after a change.

| Variable | Default | Notes |
| --- | --- | --- |
| `SMTP_HOST`, `SMTP_PORT` | `mailpit`, `1025` | Mailpit's SMTP port is reachable only inside the stack |
| `SMTP_SECURE` | `false` | `true` = TLS from the first byte (port 465) |
| `SMTP_USER`, `SMTP_PASSWORD` | unset | Both or neither |
| `MAIL_FROM` | `Agora <no-reply@agora.localhost>` | |
| `PUBLIC_APP_ORIGIN` | dev `https://localhost:8443`, prod `https://localhost` | Origin only; required and https in production |
| `MAIL_SEND_TIMEOUT_MS` | `10000` | One attempt, connection to final reply |
| `MAIL_RETRY_DELAYS_MS` | `2000,5000` | Waits between attempts; up to 5; empty = one attempt |
| `MAIL_ADDRESS_LIMIT`, `MAIL_ADDRESS_WINDOW_SECONDS` | `3`, `900` | Mails per address in any 15 minutes, all purposes together |

The address limit lives in Core's memory: it starts empty when Core restarts and counts per Core instance (Core runs one). It keys on a hash of the normalised address (trimmed, lower case), so it holds no address. It tracks at most 100 000 addresses at once; when that many are inside their window, a new address is refused (`limited`, wait = the whole window) until a periodic sweep frees the addresses whose window ended, so a flood of made-up addresses stops mail for a while instead of growing Core's memory or freeing a blocked address.

## Checks

- `pnpm test` (`tests/api/mail-service.test.ts`): limit, reservations, retry policy, templates, settings, and the SMTP outcomes against a fake SMTP server, including a connection dropped after the message body (`unknown`, not retried).
- `make test-mail` on a running dev stack: sends one sample of each purpose through Core's real service (`src/commands/send-sample-mails.ts`), checks in Mailpit that each arrived once under its delivery id with the right link, and that the logs of the command, Core and Mailpit hold no address. The sample tokens match no account, so the links are checked for shape, not followed.
- To look at the six mails by hand on the machine running the stack: `docker compose … exec -T core-backend sh /usr/local/bin/with-secrets.sh node dist/commands/send-sample-mails.js you@example.test` (prod; in dev `node_modules/.bin/tsx src/commands/send-sample-mails.ts`; `with-secrets.sh` loads the database URL that Vault gives core-backend), then open http://127.0.0.1:8025. Each sample goes to `you+<purpose>@example.test`.

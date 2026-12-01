# Contract fixtures for VMS 0.5.0

This directory holds the shared fixtures between Core and VMS for API version 0.5.0. VMS owns it.
Core reviews every change. `.github/CODEOWNERS` requests that review.

A case file describes one request and the response that VMS returns to it. The VMS provider tests
prove every case. The Core consumer tests read the same files.

## Layout

Each operation has its own directory. `tokens/` contains the token templates, and `vectors/`
contains the byte vectors. Neither directory is an operation.

```text
0.5.0/
  README.md
  case.schema.json          # the schema of a case file
  token.schema.json         # the schema of a token template
  motions-open/             # POST /motions/open
    request.json            # the canonical request body
    <status>-<name>.json    # one file for each case
  account-erasures/         # PUT /internal/v1/account-erasures/{event_id}
    request.json
    <status>-<name>.json
  motions-cancel/           # POST /motions/{motion_id}/cancel
    <status>-<name>.json    # no request.json: cancel does not take a body
  motions-seal/             # POST /motions/{motion_id}/seal
    <status>-<name>.json    # no request.json: seal does not take a body
  motions-ballots-cast/     # POST /motions/{motion_id}/ballots
    request.json            # the canonical cast body
    <status>-<name>.json
  motions-ballots-withdraw/ # DELETE /motions/{motion_id}/ballots/{unit_id}
    <status>-<name>.json    # no request.json: a withdrawal does not take a body
  motions-receipt/          # GET /motions/{motion_id}/receipt/{unit_id}
    <status>-<name>.json    # no request.json: a read does not take a body
  motions-tally/            # GET /motions/{motion_id}/tally
    <status>-<name>.json
  motions-roster/           # GET /motions/{motion_id}/roster
    <status>-<name>.json
  motions-state/            # GET /motions/{motion_id}
    <status>-<name>.json
  subjects-ballots/         # GET /internal/v1/subjects/{subject_id}/ballots
    <status>-<name>.json    # no request.json: a read does not take a body
  tokens/
    service.json            # the service token template
    erasure.json            # the erasure token template
    user.json               # the user token template
  vectors/
    leaf_vectors.json       # leaves, nodes, roots and inclusion paths
    digest_vectors.json     # digests, the signature and the rejected decimals
```

## Case files

| Key | Content |
| --- | --- |
| `$schema` | `"../case.schema.json"`, required, for editors and validators |
| `case` | the file name without `.json` |
| `state` | the provider state, in snake case |
| `request` | `method` (`GET`, `POST`, `PUT` or `DELETE`), `path`, `auth` and an optional `body` |
| `response` | `status` and `body` |
| `core` | the Core handling |

A case file name is `<status>-<kebab words>.json`. The three digits equal `response.status`. The
loaders collect only the names that match `[1-5][0-9][0-9]-*.json`. `request.json` is not a case.
The VMS loader reads every operation directory. A test id is `<directory>/<case>`, because two
directories can have the same case name.

### `auth`

`auth` selects the `Authorization` header.

| Value | `Authorization` header |
| --- | --- |
| `service` | a service token, signed from `tokens/service.json` with the test service key |
| `none` | the request does not have the header |
| `service-unknown-key` | the claims of `tokens/service.json`, signed with a key that VMS does not have |
| `erasure` | an erasure token, signed from `tokens/erasure.json` with the test erasure key |
| `erasure-unknown-key` | the claims of `tokens/erasure.json`, signed with a key that VMS does not have |
| `user` | a user token, signed from `tokens/user.json` with the test user key |
| `user-unknown-key` | the claims of `tokens/user.json`, signed with a key that VMS does not have |
| `user-not-on-roster` | the claims of `tokens/user.json` with the `sub` `4f649d2a-6a6c-400c-b9f9-bc8153c59634`, signed with the test user key. No roster of the fixtures holds that user |

The test user key is `USER_PRIVATE_KEY` in `vms/tests/auth_helpers.py`. A case selects a caller
without a roster row only through `user-not-on-roster`.

### `body` and `$ref`

An `open` request, an `erasure` request and a `cast` request have a body. A `cancel` request, a
`seal` request, a `withdraw` request and a read do not have one. A case without a request body
omits `body`. A request `"body": null` fails the VMS loader, because a response `"body": null`
means zero bytes. The VMS provider tests send zero bytes for a request without a body. They
do not send `{}` or a JSON `null`.

A request body is an object. `{"$ref": "request.json"}` takes the body from `request.json` in the
directory of the case. Every other top-level key of the case body replaces the key of the same
name. The override is shallow. A `roster` key replaces the whole roster, as in the `open` 422
cases.

A case body without `$ref` is the whole request body. `422-missing-unit` of
`motions-ballots-cast` uses that form, because an override cannot remove a key.

### The motion id

The VMS test chain keeps every anchor for the whole test run. The VMS provider tests therefore
give each case a new motion id. They replace the motion id in the places that the table names. The
Core consumer tests keep the literal id and compare the path exactly.

| Directory | The motion id of a case |
| --- | --- |
| `motions-open/` | the body key `id`. The path does not hold a motion id |
| `motions-cancel/` | the literal in the path. The case does not have a body |
| `motions-seal/` | the literal in the path. The case does not have a body |
| `motions-ballots-cast/` | the literal in the path and in the top-level `motion_id` of the response body |
| `motions-ballots-withdraw/` | the literal in the path. The case does not have a body |
| `account-erasures/` | the case does not hold one. The path holds the event id |
| `motions-receipt/` | the literal in the path and in the top-level `motion_id` of a 200 body |
| `motions-tally/` | the literal in the path and in the top-level `motion_id` of a 200 body |
| `motions-roster/` | the literal in the path and in the top-level `motion_id` of a 200 body |
| `motions-state/` | the literal in the path and in the top-level `motion_id` of a 200 body |
| `subjects-ballots/` | the literal in the `motion_id` of each row of `unit_ballots`. The path holds the subject id |

The literal is `b032b3e2-5ed0-4875-9b39-4fea2fa5c86e`, the `id` of `motions-open/request.json`.
The provider tests replace that literal only in three places: a path, the top-level `motion_id` of
a response body, and the `motion_id` of each object in a list under a top-level key. A case
therefore does not use `id` as a key for another purpose. It also does not use the literal for
another value.

### The event id

The path of every erasure case contains the same lowercase UUID
`85d5f1bb-4d7c-428c-b3be-71f1e14dcf58`. `request.json` does not contain it. The VMS provider tests
keep it, because each test starts with an empty database. The erasure does not write to the chain.
The provider states read the event id from the path and the subject from the body. A Core consumer
test compares the path exactly, as the `open` test does.

### The unit id

The path of a withdraw case holds a unit id after the motion id. In every withdraw case except
`403-other-unit`, it is `674d9051-de44-48a2-970d-b76e506a4567`, the unit of the `sub` of
`tokens/user.json`. `403-other-unit` holds `899c4aeb-0d43-45a0-8425-b21ed5ab57c8`, the unit of
another roster user. The provider tests keep the unit id, because each state opens the motion
with the roster of `motions-open/request.json`. A cast case holds the unit id in its body.

The path of a receipt case also holds a unit id after `/receipt`. In every receipt case except
`404-no-ballot`, it is `674d9051-de44-48a2-970d-b76e506a4567`, the unit of the cast in the states
of `200-live-ballot` and `404-withdrawn`. `404-no-ballot` holds
`899c4aeb-0d43-45a0-8425-b21ed5ab57c8`, a roster unit without a ballot. The provider tests keep
the unit id.

### The subject id

The path of a `subjects-ballots` case holds a subject id. In every case except `200-unknown-subject`
and `422-uppercase-subject-id`, it is `461a84f2-0b04-4ef1-8ecb-1978df7e911a`, the `sub` of
`tokens/user.json`. That subject shares the unit `674d9051-de44-48a2-970d-b76e506a4567` with
`f55b38da-ed80-41f9-9cc1-97def1b88987`, the co-owner who casts in the states. `200-unknown-subject`
holds `4f649d2a-6a6c-400c-b9f9-bc8153c59634`, the subject of `user-not-on-roster`.
`422-uppercase-subject-id` holds the first subject in uppercase. The provider tests keep the
subject id, because each state opens the motion with the roster of `motions-open/request.json`.

### The unit ballots

A 200 of `subjects-ballots` holds one row for each roster row of the subject, in `motion_id`,
`unit_id` order. The list also holds the rows of a motion in `anchoring` or `cancelled`. A row
holds the latest ballot event of the unit. A co-owner of the unit may have cast it, as in
`200-co-owner-voted`. After a withdrawal, the row holds `withdrawn` and the time of the withdrawal.
A unit without a ballot has a row with a `null` `choice` and `cast_at`.

An erasure nulls the subject on its roster rows, so the route then returns an empty list, as in
`200-erased`. The erasure does not remove the ballot events of the unit. VMS reads the rows at
request time, in one statement. The rows of a response come from one snapshot. The route does not
take a lock.

## Response comparison

The comparison covers the status and the body. It does not cover the headers. A 401 also returns a
`WWW-Authenticate` header. The fixtures do not describe it. A case compares one response. It does
not compare two responses, such as an open and its replay.

Every value compares exactly. An extra key or a missing key fails the case. `true` and `1` differ.
A fixture holds a decimal value as a string, such as a weight. The VMS matcher compares
`1` and `1.0` as different values.

A leaf `{"$match": "<regex>"}` compares a string with a full regex match. It stands for a value
that changes from run to run, such as `tx_hash`. A pattern uses only the syntax that Python `re`
and JavaScript `RegExp` share. Write `[0-9]`, not `\d`. Python `\d` also matches non-ASCII digits.
The match covers the whole string, as `re.fullmatch` does.

A cast response and the 200 of a read hold `motion_id`, at the top level or in the rows of a list.
A Core consumer test compares the literal motion id exactly. A VMS provider test first replaces
the literal with the motion id of the case. It replaces the top-level `motion_id` of the expected
body and the `motion_id` of each object in a list under a top-level key. It does not replace any
other value. A response for another motion therefore fails.

`"body": null` means that the response has no bytes. Only a 204 case uses it. It is not a JSON
`null`. The VMS provider tests compare the content with empty bytes and do not parse it. A 422
case contains the whole body, with every entry of `detail`. The Core handling of a 422 depends
only on the status.

A Core consumer test compares the `on_chain` of a state 200 exactly. `true` means that the slot
of the status holds a nonzero value. VMS does not compare the value with the expected anchor.
`false` means that the slot was empty at the read. An older anchor can still arrive. `null`
means that VMS did not read the chain, or that the read failed.

## Provider states

`state` names the situation of VMS before the request. VMS implements each state in
`vms/tests/contract/states.py`. The Core consumer tests do not run the state. For Core, the name
only documents the situation.

A case with an unknown state fails the VMS tests. A registered state without a case also fails them.

## Core handling

`core` names the Core handling that Core approved. Contract v2 (#132) covers `open`, with the cancel
rule of #132 comment 5974310789. #145 covers the erasure. #211 comment 6248504099 covers `cancel`.
\#212 comment 6248507228 covers `seal`. #213 comment 6249442236 covers cast and withdraw. #214
comment 6251047389 covers the reads. The review of #331 covers the subject ballots read. VMS
checks only that the value is valid. The Core consumer tests assert the handling.

| Value | Core handling |
| --- | --- |
| `success` | Core records the delivery of the command or event. For a voter action, Core reports the result to the voter and does not store the ballot. For a read, Core validates the body before it uses it. A read does not record a delivery. A state 200 is not enough for Core to publish a result or finish a seal |
| `retry` | Core delivers the command or event again later. For a voter action, the voter can send the action again, and Core then repeats every check and signs a new token. Core does not send the action again by itself. `fresh-token` is the only automatic resend of a voter action |
| `retry-or-cancel` | Core may retry, or cancel at once when no older `open` attempt is unresolved. This request did not broadcast, but an older attempt can still reach the chain |
| `conflict` | Core stops the command, because VMS stores the motion with other data |
| `cancelled` | Core records `CANCELLED_BY_ADMIN` and does not retry |
| `operator` | Core stops the automatic delivery of this command or event until an operator acts. For the erasure, the stop covers one event. For a voter action, Core ends the action, checks the account and the authorization again, and does not block the motion. An operator inspects a mismatch that stays. A 403 can follow an erasure after the check of Core, so it does not prove that the rosters differ. Core does not show the voter which 403 detail VMS returned. For a read, an operator inspects the cause. A 404 `unknown motion` does not prove that data was lost. Core classifies every 500 of a read as `operator`, also a 500 with a body that is not JSON. Core does not log the content of a ballot or a receipt |
| `rejected` | Core stops this attempt of the command or voter action and reads the state of the motion. The value ends the attempt. It does not end the motion or record a delivery. Core does not send the ballot again. For a read, Core does not show a result or a receipt. A 409 `motion is not sealed` does not let Core send `seal` again. After a 404 `unit never voted or withdrew`, Core reports that a receipt of a live ballot is not available. Core does not report that the person never voted, and does not name who withdrew |
| `reconcile` | Core stops the delivery of this command, or the use of this read, and reads the state of the motion. Core then handles the state that it reads. The value does not open the voting again. For a `/roster` read, Core does not show a roster. A `cancelled` motion stays cancelled. Core does not send `open` again |
| `fresh-token` | Core checks the account, the unit authorization, the confirmed `open` and the deadline again. Core then signs one new user token for the same user, motion, unit and action, and sends the action once more. A second 401 or a failed check ends the action. The value does not move the close of the motion |

A value describes one command, one event, one voter action or one read. The order of several
commands follows contract v2, section 2. For `open`, `retry` means that Core retries until VMS
returns a `success` or `cancelled` response. Core sends `cancel` only after a `success`. After
`cancelled`, Core does not send `cancel`. An `open` attempt is unresolved after a timeout, a
connection failure or a 503 other than `anchor wallet has insufficient funds`. It stays
unresolved until a later `open` returns a `success` or `cancelled` response. For `seal`,
`retry` does not allow `cancel`.

### Corrections to contract v2

Core approved one change to the handling of contract v2 (#132 comment 5850418801).

| Command | Response | Contract v2 | Now | Approval |
| --- | --- | --- | --- | --- |
| `seal` | `409 no_roster_commitment` | deliver or reconcile `open`, then retry `seal` | `operator` | [#212 comment 6248507228](https://github.com/mike-k-git/agora/issues/212#issuecomment-6248507228) |

The chain does not hold the roster anchor of an `open`, `sealing` or `sealed` motion, for example
after a chain reset. A retry of `open` does not repair it, because `open` returns the stored
hash and does not read the chain.

## Token templates

`tokens/service.json`, `tokens/erasure.json` and `tokens/user.json` contain the header and the
claims of each token. A template does not contain a signed token, because a signed token expires.
`exp` and `iat` are relative to the signing time. `+240s` means 240 s after the signing time, and
`+0s` is the signing time. Each side signs the template at test time with its own test key.

The `auth` value of a case selects the template. The erasure template omits `iat`. Core's signer
may send it, and VMS accepts it. The user template holds `iat`, because VMS requires `iat` in a
user token and rejects an `exp` more than 300 s after it.

The `sub` of `tokens/user.json` is `461a84f2-0b04-4ef1-8ecb-1978df7e911a`, a co-owner of unit
`674d9051-de44-48a2-970d-b76e506a4567` in `motions-open/request.json`. The other co-owner,
`f55b38da-ed80-41f9-9cc1-97def1b88987`, casts the earlier ballot in the states of
`201-changed-choice`, `200-same-choice`, `204-withdrawn` and `204-withdrawn-again`.

Both sides take `iat` and `exp` from one `now`, rounded down to whole Unix seconds. Core's
signer shortens `exp` when the close of the motion is less than 330 s away. The fixtures do not
cover a shortened `exp`. #161 tests the tokens of the last 30 s before the close in VMS.

## Byte vectors

`vectors/` holds byte vectors for the hashes and the signature that VMS computes. A Core verifier
checks its own code against them. Each row holds the inputs, the expected value and an `oracle`.

An oracle is a bash command. It computes the expected value without the VMS code. It needs `bash`,
`xxd`, `sha256sum`, `grep` and `cast` 1.8.1 from Foundry. The VMS dev image holds every tool, and
`make test-vms` runs every oracle. A row of `roster_digest` or `decision_digest` also holds `cast`,
a second command that builds the same words with `cast abi-encode`.

| Key | Expected value | Description in `vms/API.md` |
| --- | --- | --- |
| `commitment` | `expected_hex` | the `salt` of the receipt route. `API.md` does not give the construction, so the oracle shows it |
| `ballot_leaf` | `expected_hex` | the receipt route. `API.md` does not give the construction, so the oracle shows it |
| `node`, `merkle_root` | `expected_hex` | recipe 3, the fold of the leaves |
| `roster_leaf`, `policy_leaf` | `expected_hex` | recipe 3, the two kinds of leaf |
| `verify_inclusion` | `root_hex` | the `merkle_path` of the receipt route. The fold follows recipe 3 |
| `roster_digest` | `expected_hex` | recipe 3, last paragraph, with the encoding of recipe 1 |
| `decision_digest` | `expected_hex` | recipe 1 |
| `signature` | `signature_hex` and `signer` | recipe 1, the signature check |
| `rejected_decimal` | exit status 1 | recipe 1, the three rules of the decimal |

**Warning:** the `private_key` of `signature[0]` is the key of anvil account 0, and that key is
public. Never use it on Fuji or on another public chain.

`signature_hex` holds 130 lowercase hex characters without a `0x` prefix: `r`, `s` and then `v`.
`v` is 27 or 28. `signer` holds the EIP-55 form, so compare an address without case. Verify a
signature by recovery: recover the signer from `digest_hex` and `signature_hex`, and compare it
with `signer`. Do not compare the signature bytes. Two libraries give the same bytes only when
both use RFC 6979 nonces.

A row of `rejected_decimal` holds a `value`, the `rule` of recipe 1 that rejects it, and an
`oracle` that exits 1. A verifier rejects each value. Rule 2 does not have its own row, because
`"250.00"` already fails rule 1. The rows are a minimum set.

`decision_digest[6]` holds `tally_yes` `"02.5000"`, a leading zero that rule 1 accepts. A verifier
accepts the row. Its `expected_hex` equals the `expected_hex` of `decision_digest[0]`, because
both decimals scale to `25000`.

## Version

The directory name is the API version that VMS serves at `/openapi.json`. A VMS test compares the
two. The VMS tests read only the directory of the served version. `vectors/` moves with the
directory to a new version.

## Schemas

`case.schema.json` and `token.schema.json` come from the Pydantic models in
`vms/tests/contract/models.py`. Do not edit them by hand. A VMS test compares each file with its
model.

After a change to a model, regenerate both files. Run the command from the root of the repository,
while the `vms` container of the dev stack runs (`make dev` or `make dev-vms`). The command runs
the generator in that container, with the Pydantic version of `vms/constraints.txt`.

```bash
make schemas-vms
```

The schemas have three limits:

- `case.schema.json` does not hold the rule that the three digits of `case` equal
  `response.status`. JSON Schema cannot compare two fields. The VMS loader checks the rule.
- A Pydantic upgrade can change the generated files. The schema test then fails and names the
  command above.
- `case` equals the file name, and `$ref` is a string. The schema does not hold either rule. The
  VMS loader checks both.

## New cases

1. Add `<status>-<name>.json` to the directory of the operation. A new operation gets its own
   directory. It gets a `request.json` only when its request has a body.
2. For a new state, add a function to `STATES` in `vms/tests/contract/states.py`.
3. Run `make test-vms`.

## New vectors

1. Compute the expected value with the oracle, not with the VMS code.
2. Add the row to its key in `leaf_vectors.json` or `digest_vectors.json`. A new key also needs a
   type in `vms/tests/vectors.py`. A key whose expected field is not `expected_hex` also needs an
   entry in `PAIRS` of `vms/tests/test_vector_oracles.py`.
3. Run `make test-vms`. It runs the oracle and the VMS test of the row.

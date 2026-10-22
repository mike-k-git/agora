# Contract fixtures for VMS 0.5.0

This directory holds the shared fixtures between Core and VMS for API version 0.5.0. VMS owns it.
Core reviews every change. `.github/CODEOWNERS` requests that review.

A case file describes one request and the response that VMS returns to it. The VMS provider tests
prove every case. The Core consumer tests read the same files.

## Layout

Each operation has its own directory. `tokens/` contains the token templates
and is not an operation.

```text
0.5.0/
  README.md
  case.schema.json        # the schema of a case file
  token.schema.json       # the schema of a token template
  motions-open/           # POST /motions/open
    request.json          # the canonical request body
    <status>-<name>.json  # one file for each case
  account-erasures/       # PUT /internal/v1/account-erasures/{event_id}
    request.json
    <status>-<name>.json
  motions-cancel/         # POST /motions/{motion_id}/cancel
    <status>-<name>.json  # no request.json: cancel does not take a body
  motions-seal/           # POST /motions/{motion_id}/seal
    <status>-<name>.json  # no request.json: seal does not take a body
  tokens/
    service.json          # the service token template
    erasure.json          # the erasure token template
```

## Case files

| Key | Content |
| --- | --- |
| `$schema` | `"../case.schema.json"`, required, for editors and validators |
| `case` | the file name without `.json` |
| `state` | the provider state, in snake case |
| `request` | `method` (`POST` or `PUT`), `path`, `auth` and an optional `body` |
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

### `body` and `$ref`

An `open` request and an erasure request have a body. A `cancel` request and a `seal` request
do not have one. A case without a request body omits `body`. A request `"body": null` fails the
VMS loader, because a response `"body": null` means zero bytes. The VMS provider tests send zero
bytes for a request without a body. They do not send `{}` or a JSON `null`.

A request body is an object. `{"$ref": "request.json"}` takes the body from `request.json` in the
directory of the case. Every other top-level key of the case body replaces the key of the same
name. The override is shallow. A `roster` key replaces the whole roster, as in the `open` 422
cases.

### The motion id

The VMS test chain keeps every anchor for the whole test run. The VMS provider tests therefore
give each case a new motion id. They replace the motion id in the places that the table names. The
Core consumer tests keep the literal id and compare the path exactly.

| Directory | The motion id of a case |
| --- | --- |
| `motions-open/` | the body key `id`. The path does not hold a motion id |
| `motions-cancel/` | the literal in the path. The case does not have a body |
| `motions-seal/` | the literal in the path. The case does not have a body |
| `account-erasures/` | the case does not hold one. The path holds the event id |

The literal is `b032b3e2-5ed0-4875-9b39-4fea2fa5c86e`, the `id` of `motions-open/request.json`.
The provider tests replace only that literal in a path. A case therefore does not use `id` as a key
for another purpose. It also does not use the literal for another value.

### The event id

The path of every erasure case contains the same lowercase UUID
`85d5f1bb-4d7c-428c-b3be-71f1e14dcf58`. `request.json` does not contain it. The VMS provider tests
keep it, because each test starts with an empty database. The erasure does not write to the chain.
The provider states read the event id from the path and the subject from the body. A Core consumer
test compares the path exactly, as the `open` test does.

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

`"body": null` means that the response has no bytes. Only a 204 case uses it. It is not a JSON
`null`. The VMS provider tests compare the content with empty bytes and do not parse it. A 422
case contains the whole body, with every entry of `detail`. The Core handling of a 422 depends
only on the status.

## Provider states

`state` names the situation of VMS before the request. VMS implements each state in
`vms/tests/contract/states.py`. The Core consumer tests do not run the state. For Core, the name
only documents the situation.

A case with an unknown state fails the VMS tests. A registered state without a case also fails them.

## Core handling

`core` names the Core handling that Core approved. Contract v2 (#132) covers `open`, with the cancel
rule of #132 comment 5974310789. #145 covers the erasure. #211 comment 6248504099 covers `cancel`.
\#212 comment 6248507228 covers `seal`. VMS checks only that the value is valid. The Core consumer
tests assert the handling.

| Value | Core handling |
| --- | --- |
| `success` | Core records the delivery of the command or event |
| `retry` | Core delivers the command or event again later |
| `retry-or-cancel` | Core may retry, or cancel at once when no older `open` attempt is unresolved. This request did not broadcast, but an older attempt can still reach the chain |
| `conflict` | Core stops the command, because VMS stores the motion with other data |
| `cancelled` | Core records `CANCELLED_BY_ADMIN` and does not retry |
| `operator` | Core stops the automatic delivery of this command or event until an operator acts. For the erasure, the stop covers one event |
| `rejected` | Core stops this attempt of the command and reads the state of the motion. The value ends the attempt. It does not end the motion or record a delivery |
| `reconcile` | Core stops the delivery of this command and reads the state of the motion. Core then handles the state that it reads. The value does not open the voting again |

A value describes one command or one event. The order of several commands follows contract v2,
section 2. For `open`, `retry` means that Core retries until VMS returns a `success` or `cancelled`
response. Core sends `cancel` only after that. An `open` attempt is unresolved after a timeout, a
connection failure or `503 anchoring did not complete`, until a later `open` returns a `success` or
`cancelled` response. For `seal`, `retry` does not allow `cancel`.

### Corrections to contract v2

Core approved one change to the handling of contract v2 (#132 comment 5850418801).

| Command | Response | Contract v2 | Now | Approval |
| --- | --- | --- | --- | --- |
| `seal` | `409 no_roster_commitment` | deliver or reconcile `open`, then retry `seal` | `operator` | [#212 comment 6248507228](https://github.com/mike-k-git/agora/issues/212#issuecomment-6248507228) |

The chain does not hold the roster anchor of an `open`, `sealing` or `sealed` motion, for example
after a chain reset. A retry of `open` does not repair it, because `open` returns the stored
hash and does not read the chain.

## Token templates

`tokens/service.json` and `tokens/erasure.json` contain the header and the claims of each
token. A template does not contain a signed token, because a signed token expires. `exp` is
relative. `+240s` means 240 s after the signing time. Each side signs the template at test time
with its own test key.

The `auth` value of a case selects the template. The erasure template omits `iat`. Core's signer
may send it, and VMS accepts it.

## Version

The directory name is the API version that VMS serves at `/openapi.json`. A VMS test compares the
two. The VMS tests read only the directory of the served version.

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

# Contract fixtures for VMS 0.5.0

This directory holds the shared fixtures between Core and VMS for API version 0.5.0. VMS owns it.
Core reviews every change. `.github/CODEOWNERS` requests that review.

A case file describes one request and the response that VMS returns to it. The VMS provider tests
prove every case. The Core consumer tests read the same files.

## Layout

Each operation has its own directory.

```text
0.5.0/
  README.md
  case.schema.json        # the schema of a case file
  token.schema.json       # the schema of a token template
  motions-open/
    request.json          # the canonical request body
    <status>-<name>.json  # one case for each file
  tokens/
    service.json          # the service token template
```

## Case files

| Key | Content |
| --- | --- |
| `$schema` | `"../case.schema.json"`, required, for editors and validators |
| `case` | the file name without `.json` |
| `state` | the provider state, in snake case |
| `request` | `method`, `path`, `auth` and `body` |
| `response` | `status` and `body` |
| `core` | the Core handling |

A case file name is `<status>-<kebab words>.json`. The three digits equal `response.status`. The
loaders collect only the names that match `[1-5][0-9][0-9]-*.json`. `request.json` is not a case.

### `auth`

`auth` selects the `Authorization` header.

| Value | `Authorization` header |
| --- | --- |
| `service` | a service token, signed from `tokens/service.json` with the test service key |
| `none` | the request does not have the header |
| `service-unknown-key` | the claims of `tokens/service.json`, signed with a key that VMS does not hold |

### `body` and `$ref`

A request body is an object. `{"$ref": "request.json"}` takes the body from `request.json` in the
directory of the case. Every other top-level key of the case body replaces the key of the same
name. The override is shallow. A `roster` key replaces the whole roster, as in the 422 cases.

### The motion id

The VMS test chain keeps every anchor for the whole test run. The VMS provider tests therefore
replace `id` with a new UUID for each case. The Core consumer tests keep the literal id.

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

## Provider states

`state` names the situation of VMS before the request. VMS implements each state in
`vms/tests/contract/states.py`. The Core consumer tests do not run the state. For Core, the name
only documents the situation.

A case with an unknown state fails the VMS tests. A registered state without a case also fails them.

## Core handling

`core` holds the Core handling from contract v2 (#132). VMS checks only that the value is valid. The
Core consumer tests assert the handling.

| Value | Core handling |
| --- | --- |
| `success` | Core records the response |
| `retry` | Core retries `open` until VMS returns a status other than 503, and sends `cancel` only after that |
| `retry-or-cancel` | Core may retry or cancel at once, because VMS did not broadcast |
| `conflict` | Core stops the command, because VMS holds the motion with other data |
| `cancelled` | Core records `CANCELLED_BY_ADMIN` and does not retry |
| `operator` | Core stops automatic delivery until an operator acts |

## Token templates

`tokens/service.json` holds the header and the claims of the service token. It does not hold a
signed token, because a signed token expires. `exp` is relative. `+240s` means 240 s after the
signing time. Each side signs the template at test time with its own test key.

## Version

The directory name is the API version that VMS serves at `/openapi.json`. A VMS test compares the
two. The VMS tests read only the directory of the served version.

## Schemas

`case.schema.json` and `token.schema.json` come from the Pydantic models in
`vms/tests/contract/models.py`. Do not edit them by hand. A VMS test compares each file with its
model.

After a change to a model, regenerate both files. Run the command on the host, from `vms/`. The
container mounts `contracts/` read-only.

```bash
uv run python -m tests.contract.models ../contracts/vms/0.5.0
```

The schemas have three limits:

- `case.schema.json` does not hold the rule that the three digits of `case` equal
  `response.status`. JSON Schema cannot compare two fields. The VMS loader checks the rule.
- A Pydantic upgrade can change the generated files. The schema test then fails and names the
  command above.
- `case` equals the file name, and `$ref` is a string. The schema does not hold either rule. The
  VMS loader checks both.

## New cases

1. Add `<status>-<name>.json` to the directory of the operation.
2. For a new state, add a function to `STATES` in `vms/tests/contract/states.py`.
3. Run `make test-vms`.

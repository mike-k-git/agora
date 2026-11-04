# Form validation

Every form validates twice before Core sees it, and Core validates again. Core's rule
always wins: the frontend copies a rule only so the person hears about it next to the
field and not as a refusal after the round trip.

The same zod schema runs in the browser (react-hook-form) and on the server (the Server
Action or the Route Handler), so a request that skips the form meets the same rule.

## Forms that reach Core

Checked on the dev stack on 2026-11-03: each boundary value went through the form's
schema and through Core itself, and the answers agree except where this table says so.

| Form | Field | Frontend | Core | On a refusal |
|---|---|---|---|---|
| Sign in | email | trimmed, valid, at most 255 | the same, lowercased | message under the field |
| Sign in | password | 8 to 128 characters, counted in code points | the same | message under the field |
| Register | email | trimmed, valid, at most 255 | the same, lowercased | message under the field; a taken address gets Core's words |
| Register | password, repeat | 8 to 128 code points, both equal | 8 to 128 code points | message under the field |
| Register | terms | must be ticked | not sent: recording it is #225 | message under the field |
| Register | invitation code | at most 64, then refused with a sentence | not part of `POST /auth/register` | the form says codes are not accepted yet |
| Join a building | token | 43 base64url characters | the same, and it must decode to 32 bytes | Core's words for a token of the right shape that is not real |
| Ask for a building | name | trimmed, 1 to 255 | the same | message under the field |
| Ask for a building | address | trimmed, at most 255, empty means none | the same, may be null | message under the field |
| Add a unit | number | trimmed, 1 to 255 | the same, unique in the building | message under the field; a duplicate gets Core's 409 |
| Add a unit | name | trimmed, at most 255, empty means none | trimmed, 1 to 255, optional | message under the field |
| Building settings | name | trimmed, 1 to 255 | the same | message under the field |
| Building settings | address | trimmed, at most 255, empty sends null | trimmed, 1 to 255, may be null | message under the field |
| Invite a resident | email | trimmed, valid, at most 255 | the same, lowercased | message under the field |

Core's password check also refuses a lone surrogate, which the form does not copy. No
keyboard produces one, and if a paste did, it would be refused by Core with a 400.

## Motion forms

Their rules follow the accepted contract. A draft, an edit and a publication ran through
nginx and the WAF on a real Core on 2026-11-04, and a resident's write got Core's 403.
Text with `<script>`, `onload=` or `../` is refused by the WAF, and the form explains it.

| Form | Field | Frontend | Core's contract |
|---|---|---|---|
| Motion draft | title | trimmed, 1 to 255, no NUL | the same |
| Motion draft | description | trimmed, not empty, no NUL | the same |
| Motion draft | quorum, passing | a percentage from 0 to 100, passing above 0, sent as a four-decimal ratio | the same ratio, passing above `0.0000` |
| Motion draft | opens, closes | both required, at least 30 minutes apart, sent in UTC | the same |

## Forms with no Core route

These run on the demo store only, and against Core the section is hidden or the control
is off. A rule here is the demo's own, not an agreed one.

| Form | Field | Rule | Why it does not reach Core |
|---|---|---|---|
| Settings | display name | 2 to 80 characters | no `PATCH /auth/me` yet (#261), so the field is off |
| Proposals, chat, search | text | required | no Core route (`lib/demo-only.ts`) |
| Delete a building | typed name | must equal the building's name | no `DELETE /organizations/:id`, so Core's 404 reads as not available |

## Not a form rule

`/verify` reads a file and sends nothing to Core: its checks are the verifier's, in
`lib/receipt`. It has no size limit on that file yet.

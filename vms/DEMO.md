# Demo. One motion, start to finish

Three roles: the **board** runs the poll, a **resident** votes, and an **auditor** (anyone)
checks the math without trusting the server. Stack must be up per SETUP.md; `jq` optional but
used below.

```mermaid
stateDiagram-v2
    draft --> open : POST /open — roster frozen + anchored
    open --> open : ballots cast / changed / withdrawn
    open --> sealing : POST /seal
    sealing --> closed : root signed + anchored
    closed --> closed : tally, receipts, verification
```

Demo units (from the fixture roster):

| Unit | id | weight | note |
|------|----|--------|------|
| 1A | `13c977ac-9f63-4e6c-97fd-3aa676eb18f3` | 1.0 | |
| 1B | `ef63839b-3ba8-45b9-9b37-64d566cc0b34` | 1.0 | will change its vote |
| 2A | `7df56991-7220-4a47-baf8-da63c6c5dfc6` | 0.5 | ineligible (delinquent) |
| 2B | `d5dc1fc6-3eb2-4674-bba4-69a65af63758` | 1.0 | will withdraw |
| 3A | `eaea96fa-bd28-4817-bd02-34e19e4aa5c7` | 1.0 | |
| 4A | `be74fa00-40de-4e4a-84ea-3912f8830987` | 2.5 | weighted unit |

## 1. Board: create and open

```bash
BASE=http://localhost:8000
MID=$(curl -s -X POST $BASE/motions | jq -r .id)
curl -s -X POST $BASE/motions/$MID/open | jq
```

The open response returns a **transaction hash**. The roster (who may vote, at what weight)
is now frozen and its fingerprint is on the chain, *before* any ballot exists. Changing
anyone's weight after this point is detectable by anyone.

## 2. Resident: cast, change, withdraw

```bash
vote() { curl -s -X POST $BASE/motions/$MID/ballots \
  -H 'content-type: application/json' \
  -d "{\"unit_id\": \"$1\", \"choice\": \"$2\"}"; }

vote 13c977ac-9f63-4e6c-97fd-3aa676eb18f3 yes            # 1A
vote ef63839b-3ba8-45b9-9b37-64d566cc0b34 abstain        # 1B ... second thoughts:
vote ef63839b-3ba8-45b9-9b37-64d566cc0b34 no             # 1B changes to no
vote eaea96fa-bd28-4817-bd02-34e19e4aa5c7 abstain        # 3A
vote be74fa00-40de-4e4a-84ea-3912f8830987 yes            # 4A (weight 2.5)
vote d5dc1fc6-3eb2-4674-bba4-69a65af63758 no             # 2B ... then withdraws:
curl -s -X DELETE $BASE/motions/$MID/ballots/d5dc1fc6-3eb2-4674-bba4-69a65af63758 -i | head -1
```

Each cast returns a salted **commitment**. The voter's private link to their ballot. Nothing
is ever updated or deleted: a change or withdrawal is a new event, and only the latest one
counts. Show the ineligible unit bouncing:

```bash
vote 7df56991-7220-4a47-baf8-da63c6c5dfc6 yes            # 2A -> 403, not on the roster
```

## 3. Board: seal

```bash
curl -s -X POST $BASE/motions/$MID/seal
```

The server builds a Merkle tree over the live ballots, computes the outcome, signs the root,
and anchors it on chain. The result is now immutable. The server itself can no longer alter
it without the chain contradicting it.

## 4. Anyone: read the published result

```bash
curl -s $BASE/motions/$MID/tally | jq '{outcome, tally_yes, tally_no, tally_abstain, quorum_met, sealed_root}'
```

Expected: **passed**: yes 3.5 (1A + 4A's 2.5), no 1.0 (1B's final choice), abstain 1.0;
2B's withdrawn ballot is in neither tally nor quorum. The response also carries every leaf's
ingredients; an auditor can re-add the weights and re-fold the tree; they don't have to
believe the totals.

## 5. Voter: verify your own receipt without trusting the server

```bash
curl -s $BASE/motions/$MID/receipt/13c977ac-9f63-4e6c-97fd-3aa676eb18f3 > receipt.json
python wireframe/verifier.py receipt.json
```

```
PASS -- receipt.json
PASS -- signature is verified
```

`verifier.py` shares no code with the server: it rebuilds the ballot leaf from the receipt,
folds the inclusion path to a root, checks it against the signed root, and recovers the
signer's address. Tamper with one field and it fails:

```bash
jq '.choice = "no"' receipt.json > tampered.json
python wireframe/verifier.py tampered.json ; echo "exit: $?"
```

```
-- FAIL --
exit: 1
```

That is the whole pitch in one line: **the math, not the server, is the authority.**

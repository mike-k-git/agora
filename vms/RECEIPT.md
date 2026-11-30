# Rebuild a receipt by hand

A receipt proves that the ballot of one unit is in the sealed result. This file shows each hash
of that proof and the reason for each step. A resident can check a receipt locally with common
shell tools. The signature check of step 6 also needs Python. Use the synthetic fixture below for
a shared example. A downloaded receipt includes the unit ID and ballot choice.

Steps 1–5 and the chain read of step 6 follow `vms/verifier.sh`. Step 1 also rejects `withdrawn`,
which the script accepts. The byte vectors in `contracts/vms/0.5.0/vectors/` hold a tested command
for each hash.

## Three terms

**A hash.** SHA-256 turns any input into 32 bytes, printed as 64 hex digits. The same input
always gives the same hash. A change of one byte gives a different hash. A party cannot compute
the input from the hash. A party can still try each value of a short input. Each step below
builds an input, hashes it and compares the result with a value of the receipt.

**The ballot tree and its root (`sealed_root`).** At SEAL, the VMS hashes the latest ballot of
each unit into a leaf. The tree does not hold a leaf for a withdrawn ballot. The VMS then hashes
the leaves in pairs, and the results again in pairs, until a level holds one hash. That hash is
the root, `sealed_root` in the receipt. A changed, added or removed ballot gives a different root.
A path from a leaf up to this root therefore proves that the tree holds the leaf.

**The digest of the decision (`signed_decision.primitive`).** The decision has twelve values,
among them the two roots, the tallies and the outcome. The VMS writes each value as a word of 32
bytes and hashes the twelve words. That hash is the digest. The VMS signs the digest and writes it
into the seal slot of the contract on the chain.

## The flow

```mermaid
flowchart TD
    F["Downloaded file"] -->|"jq -e .receipt"| R["Receipt"]
    R --> K["Step 1: check choice and weight"]
    K --> C["Step 2: commitment"]
    C --> L["Step 3: leaf"]
    L --> P["Step 4: fold merkle_path"]
    P --> S{"Equal to sealed_root?"}
    R --> D["Step 5: digest of twelve words"]
    D --> Q{"Equal to signed_decision.primitive?"}
    Q --> A["Step 6: signature and chain"]
```

| Step | Action | What it shows |
| --- | --- | --- |
| 1 | Check the form of `choice` and `weight` | Two different pairs cannot give one leaf |
| 2 | Rebuild the commitment | The leaf does not name the unit |
| 3 | Rebuild the leaf | The hash of the ballot in the tree |
| 4 | Fold the path to the root | The sealed tree holds the ballot |
| 5 | Rebuild the digest | The figures of the receipt give its `primitive` |
| 6 | Verify the signature and read the chain | The writer of the contract signed and anchored the digest |

## The tools and the example

Steps 1–5 need `bash`, `jq`, `xxd`, `sha256sum` and `cut`. Step 6 also needs `curl`, and Python
with `eth-account`, `eth-typing` and `eth-utils`.

The motion page downloads the file `receipt-<motion>-<unit>.json`. The file holds the receipt
inside an envelope. Save the download as `receipt-download.json` and extract the receipt:

```bash
jq -e .receipt receipt-download.json > r.json
```

The example below is the receipt of `core/frontend/tests/unit/fixtures/receipt-3-units.json`. It
is the ballot at index 2 of 3. The index starts at 0. Each command prints one line of 64 hex
digits.

| Field | Value |
| --- | --- |
| `motion_id` | `0cc8e449-6eb7-49bc-89e7-98a8fa236441` |
| `unit_id` | `bbf50778-a074-44e5-be5f-d87c94473e8a` |
| `choice` | `yes` |
| `weight` | `1.0000` |
| `salt` | `38355906e5c938b84c3e72b058a88cd445ebe3e7204f62560b4f6d5d4d5b74cc` |
| `leaf_index`, `leaf_count` | `2`, `3` |
| `merkle_path` | `ea5f1d8f448c6108ebe28d5957a22dc2c5d3ed49781d1633a56bc8a99edd5516` |
| `sealed_root` | `73f751e711164add7b09ccbb2496ca20bd7d06a2a837bb5f1f49afd43a5ee2bc` |

## Step 1 – check `choice` and `weight`

Caution: do not hash before this check. The leaf joins `choice` and `weight` without a
separator. `yes` with `12.0000` and `yes1` with `2.0000` therefore give the same leaf. A verifier
that skips the check accepts a weight that the engine did not seal.

Input: `choice` and `weight`.

- `choice` is exactly `yes` or `no`. The engine never returns a receipt for a withdrawn ballot.
- `weight` matches `^[0-9]+\.[0-9]{4}$`. It always has four fractional digits.

Stop when one of the two fails.

## Step 2 – the commitment

**Why.** A leaf does not name the unit. It holds the commitment instead: the hash of the
`unit_id` and a random `salt`. The VMS draws a new salt of 32 bytes for each ballot. A party that
knows only the `unit_id` cannot compute the commitment.

Input:

- `unit_id`, as text
- `salt`, as 32 raw bytes. `xxd -r -p` turns the hex digits into bytes.

```bash
{ printf '%s' bbf50778-a074-44e5-be5f-d87c94473e8a; printf '%s' 38355906e5c938b84c3e72b058a88cd445ebe3e7204f62560b4f6d5d4d5b74cc | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `71cab3c0587164bc1ce7b24d87503c7ae900360587c4f59aa7f76306beac7fe6`. Step 3 uses this
value.

## Step 3 – the leaf

**Why.** The leaf is the hash of the ballot in the tree. It binds the motion, the unit, the choice
and the weight.

Input, in this order:

- the byte `0x00`, which marks a leaf
- `motion_id`, as text
- the commitment of step 2, as 32 raw bytes
- `choice`, as text
- `weight`, as text

```bash
{ printf '%s' 00 | xxd -r -p; printf '%s' 0cc8e449-6eb7-49bc-89e7-98a8fa236441; printf '%s' 71cab3c0587164bc1ce7b24d87503c7ae900360587c4f59aa7f76306beac7fe6 | xxd -r -p; printf '%s' yes; printf '%s' 1.0000; } | sha256sum | cut -d' ' -f1
```

It prints `ecf1c44ed8b137dddccd91c83bbc3dee6d92ec9385136c7d9048cf4061001253`.

## Step 4 – fold the path to the root

**Why.** This step proves that the sealed tree holds the leaf. The verifier hashes the leaf with
its sibling on each level, until a level holds one hash. That hash must equal `sealed_root`.

A node is the SHA-256 of the byte `0x01`, the left child and the right child. The two prefixes
are those of RFC 6962. A leaf hash therefore never passes as a node hash.

### The tree of the example

The VMS sorts the leaves by their hash before it builds the tree. The index therefore does not
give the order of the votes.

```
level 2          sealed_root = node(A, leaf 2)
                  /                        \
level 1   A = node(leaf 0, leaf 1)        leaf 2
            /            \                   |
level 0   leaf 0       leaf 1             leaf 2   <- the receipt
```

Level 0 holds three leaves. Leaf 0 and leaf 1 form a pair. Leaf 2 does not have a sibling and
moves up to level 1 unchanged. On level 1, its sibling is `A`, on the left. `A` is the one
element of `merkle_path`. The receipt does not show leaf 0 or leaf 1.

### What `merkle_path` holds

The path holds the sibling at each level, from the bottom up. A level without a sibling does not
add an element. The path does not hold the hashes that the fold computes from the leaf of the
receipt. The verifier computes those hashes.

The path grows by one element when the count of leaves doubles. Eight leaves give at most 3
elements. 1000 leaves give at most 10.

### The fold

Input:

- the leaf of step 3
- `merkle_path`
- `leaf_index` and `leaf_count`. They give the side of the sibling at each level, and whether a
  sibling exists.
- the byte `0x01`, which marks a node

Start with `h` as the leaf, `i` as `leaf_index` and `n` as `leaf_count`. Repeat while `n` is
larger than 1:

1. When `i` is even and `i + 1` equals `n`, the node does not have a sibling. It moves up
   unchanged. The path does not hold an element for this level.
2. Otherwise take the next element `p` of `merkle_path`. When `i` is even, `h` becomes the node
   of `h` and `p`. When `i` is odd, `h` becomes the node of `p` and `h`.
3. Divide `i` by 2 and drop the remainder. Set `n` to `(n + 1) / 2`, also without the remainder.

At the end, `h` equals `sealed_root`. The steps also used each element of `merkle_path`. Stop
when one of the two fails.

In the example:

- Level 0: `i` is 2 and `n` is 3. Rule 1 moves the leaf up. Then `i` is 1 and `n` is 2.
- Level 1: `i` is 1, which is odd. `h` becomes the node of `A` and `h`. Then `n` is 1.

```bash
{ printf '%s' 01 | xxd -r -p; printf '%s' ea5f1d8f448c6108ebe28d5957a22dc2c5d3ed49781d1633a56bc8a99edd5516 | xxd -r -p; printf '%s' ecf1c44ed8b137dddccd91c83bbc3dee6d92ec9385136c7d9048cf4061001253 | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `73f751e711164add7b09ccbb2496ca20bd7d06a2a837bb5f1f49afd43a5ee2bc`, the `sealed_root`
of the receipt.

### A larger tree

This picture does not hold real values. It shows eight leaves, with the receipt at index 5.

```
level 3                        sealed_root
                          /                     \
level 2          C = node(0..3)                  h2
                  /          \               /         \
level 1     node(0,1)     node(2,3)        h1        B = node(6,7)
             /    \        /    \        /    \        /    \
level 0     0      1      2      3    A = 4    5      6      7
                                               ^ the receipt
```

`merkle_path` is `[A, B, C]`. The verifier computes `h1`, `h2` and the root.

- Level 0: `i` is 5, which is odd. `h1` is the node of `A` and the leaf. Then `i` is 2 and `n` is 4.
- Level 1: `i` is 2, which is even. `h2` is the node of `h1` and `B`. Then `i` is 1 and `n` is 2.
- Level 2: `i` is 1, which is odd. The root is the node of `C` and `h2`. Then `n` is 1.

## Step 5 – the digest

**Why.** Steps 1–4 prove that the tree under `sealed_root` holds the ballot. Step 5 rebuilds the
digest from `sealed_root` and the figures of the receipt. The VMS did not sign the twelve values
one by one. It signed the hash of the twelve words. An equal hash proves only that the figures
give the `primitive` of the file. Step 6 proves who signed that hash.

Input: the twelve fields of the table below. Each field becomes one word of 32 bytes, written as
64 hex digits. Five rules cover the twelve fields:

- **uuid.** Take the 32 hex digits without the dashes. Add zeros on the right up to 64 digits.
- **integer.** Write the number in hex, with zeros on the left up to 64 digits. `printf '%064x'`
  does this. Write `true` as 1 and `false` as 0.
- **decimal.** Check the form of step 1 first. Multiply the value by 10000 and write the result
  as an integer. `0.5000` gives 5000. Never delete the dot instead. `350.00` then gives the word
  of `3.5000`. Stop when the result is 2^64 or more.
- **text.** Write the UTF-8 bytes in hex. Add zeros on the right up to 64 digits.
- **hash.** Use the 64 hex digits as they are.

| # | Field | Rule | Value in the example | Word |
| --- | --- | --- | --- | --- |
| 1 | `motion_id` | uuid | `0cc8e449-6eb7-…` | `0cc8e4496eb749bc89e798a8fa236441` and 32 zeros |
| 2 | the kind, `1` for the seal slot | integer | `1` | `printf '%064x' 1` |
| 3 | `signed_decision.preimage_version` | integer | `1` | `printf '%064x' 1` |
| 4 | `roster_root`, the root of the units, the weights and the policy at OPEN | hash | `ec2681c1…` | as it is |
| 5 | `sealed_root`, the root of step 4 | hash | `73f751e7…` | as it is |
| 6 | `threshold` | decimal | `0.5000` | `printf '%064x' 5000` |
| 7 | `quorum_basis` | text | `headcount` | `68656164636f756e74` and 46 zeros |
| 8 | `quorum_threshold` | decimal | `0.5000` | `printf '%064x' 5000` |
| 9 | `tally_yes` | decimal | `3.5000` | `printf '%064x' 35000` |
| 10 | `tally_no` | decimal | `1.0000` | `printf '%064x' 10000` |
| 11 | `quorum_met` | integer | `true` | `printf '%064x' 1` |
| 12 | `outcome` | text | `passed` | `706173736564` and 52 zeros |

The command writes the twelve words in this order. `xxd -r -p` turns them into 384 bytes.
`sha256sum` hashes the bytes.

```bash
{ printf '%s' 0cc8e4496eb749bc89e798a8fa23644100000000000000000000000000000000; printf '%064x' 1; printf '%064x' 1; printf '%s' ec2681c1510100addbdf67d1a515aee99059f9da678cc1a529bf1efe8db827bb; printf '%s' 73f751e711164add7b09ccbb2496ca20bd7d06a2a837bb5f1f49afd43a5ee2bc; printf '%064x' 5000; printf '%s' 68656164636f756e740000000000000000000000000000000000000000000000; printf '%064x' 5000; printf '%064x' 35000; printf '%064x' 10000; printf '%064x' 1; printf '%s' 7061737365640000000000000000000000000000000000000000000000000000; } | xxd -r -p | sha256sum | cut -d' ' -f1
```

It prints `3ee89b1957cb0de112850c8ddcbfdb083ff3dcc7080896f55319c24d6250bff3`, the
`signed_decision.primitive` of the receipt. Stop when the two differ.

`vms/API.md`, "Verifying a decision", recipe 1, gives the same table with the ABI types.

## Step 6 – the signature and the chain

**Why.** Step 5 proves that the figures give the digest. Step 6 proves who signed the digest and
that the chain holds it. `sha256sum` cannot do these two checks.

Caution: verify the signature against the digest of step 5, not against the `primitive` of the
file. A genuine signature on a receipt with false tallies recovers to the correct signer. Only the
rebuilt digest binds the signature to these figures.

Input:

- the digest of step 5
- `signed_decision.signature`
- the contract address and the chain id
- the writer address of the contract

Get the three values from the operator. Do not take them from the file. The README gives the
contract address and the chain id of the Fuji deployment.

- **The signature.** `signed_decision.signature` is a secp256k1 signature over the EIP-191
  envelope of the digest of step 5. With `--signer`, `vms/verifier.py` verifies the signature
  against a trusted address. Set `TRUSTED_SIGNER` to the writer address of the contract, in its
  EIP-55 checksum form. Recipe 1 of `vms/API.md` gives the EIP-191 envelope.

  ```bash
  python3 vms/verifier.py r.json --signer "$TRUSTED_SIGNER"
  ```

- **The chain.** The contract holds the same digest in its seal slot, which accepts one write.
  Only the writer of the contract can write it. Recipe 2 of `vms/API.md` reads the slot with one
  `eth_call`. `vms/verifier.sh` does the same with three more arguments. `vms/verifier.py` does it
  with `--rpc`, `--contract` and `--chain-id` in place of `--signer`. The `/verify` page does it
  in the browser.

  ```bash
  bash vms/verifier.sh "$(cat r.json)" <rpc_url> <contract_address> <chain_id>
  ```

## What the steps prove

Steps 1–4 compare the inclusion path of the ballot with the supplied root. Step 5 rebuilds the
decision digest. Step 6 verifies the signature against a trusted signer. A chain read also
compares the anchor with the rebuilt digest. The steps do not prove the sum of the ballots. A
receipt is not a recount.

The signature does not cover `leaf_index` and `leaf_count`. Two positions can give the same
root. Index 2 of 3 and index 1 of 2 fold in the same way. A receipt therefore does not prove the
position of the ballot in the list.

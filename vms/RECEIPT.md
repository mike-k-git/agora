# Rebuild a receipt by hand

A receipt proves that the ballot of one unit is in the sealed result. This file shows each hash
of that proof. A resident can check a receipt locally with common shell tools. Use the synthetic
fixture below for a shared example. A downloaded receipt includes the unit ID and ballot choice.

The steps are those of `vms/verifier.sh`. The byte vectors in `contracts/vms/0.5.0/vectors/`
hold a tested command for each hash.

## The flow

```mermaid
flowchart TD
    F["Downloaded file"] -->|"jq .receipt"| R["Receipt"]
    R --> K["Step 1: check choice and weight"]
    K --> C["Step 2: commitment"]
    C --> L["Step 3: leaf"]
    L --> P["Step 4: fold merkle_path"]
    P --> S{"Equal to sealed_root?"}
    R --> D["Step 5: digest of twelve words"]
    D --> Q{"Equal to signed_decision.primitive?"}
    Q --> A["Step 6: signature and chain"]
```

## The tools and the example

The steps need `bash`, `jq`, `xxd`, `sha256sum` and `cut`.

The motion page downloads the file `receipt-<motion>-<unit>.json`. The file holds the receipt
inside an envelope. Save the download as `receipt-download.json` and extract the receipt:

```bash
jq -e .receipt receipt-download.json > r.json
```

The example below is the receipt of `core/frontend/tests/unit/fixtures/receipt-3-units.json`. It
is the ballot at index 2 of 3. Each command prints one line of 64 hex digits.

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
separator. `yes` with `12.0000` and `yes1` with `2.0000` therefore give the same leaf. A reader
that skips the check accepts a weight that the engine did not seal.

- `choice` is exactly `yes` or `no`. The engine never gives a receipt for a withdrawn ballot.
- `weight` matches `^[0-9]+\.[0-9]{4}$`. It always has four fractional digits.

Stop when one of the two fails.

## Step 2 – the commitment

The commitment hides the unit in the tree. It is the SHA-256 of the `unit_id` as text and the
`salt` as 32 raw bytes.

```bash
{ printf '%s' bbf50778-a074-44e5-be5f-d87c94473e8a; printf '%s' 38355906e5c938b84c3e72b058a88cd445ebe3e7204f62560b4f6d5d4d5b74cc | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `71cab3c0587164bc1ce7b24d87503c7ae900360587c4f59aa7f76306beac7fe6`.

## Step 3 – the leaf

The leaf is the SHA-256 of five parts in this order: the byte `0x00`, the `motion_id` as text,
the commitment as 32 raw bytes, the `choice` as text and the `weight` as text.

```bash
{ printf '%s' 00 | xxd -r -p; printf '%s' 0cc8e449-6eb7-49bc-89e7-98a8fa236441; printf '%s' 71cab3c0587164bc1ce7b24d87503c7ae900360587c4f59aa7f76306beac7fe6 | xxd -r -p; printf '%s' yes; printf '%s' 1.0000; } | sha256sum | cut -d' ' -f1
```

It prints `ecf1c44ed8b137dddccd91c83bbc3dee6d92ec9385136c7d9048cf4061001253`.

## Step 4 – fold the path to the root

A node is the SHA-256 of the byte `0x01`, the left child and the right child. The two prefixes
are those of RFC 6962: a leaf hash never passes as a node hash.

Start with `h` as the leaf, `i` as `leaf_index` and `n` as `leaf_count`. Repeat while `n` is
larger than 1:

1. When `i` is even and `i + 1` equals `n`, the node does not have a sibling. It moves up
   unchanged, and the path does not hold an element for this level.
2. Otherwise take the next element `p` of `merkle_path`. When `i` is even, `h` becomes the node
   of `h` and `p`. When `i` is odd, `h` becomes the node of `p` and `h`.
3. Divide `i` by 2 and drop the remainder. Set `n` to `(n + 1) / 2`, also without the remainder.

At the end, the steps used each element of `merkle_path`, and `h` equals `sealed_root`. Stop
when one of the two fails.

In the example, index 2 of 3 does not have a sibling and moves up. On the next level it is
index 1 of 2. The one path element is therefore the left child:

```bash
{ printf '%s' 01 | xxd -r -p; printf '%s' ea5f1d8f448c6108ebe28d5957a22dc2c5d3ed49781d1633a56bc8a99edd5516 | xxd -r -p; printf '%s' ecf1c44ed8b137dddccd91c83bbc3dee6d92ec9385136c7d9048cf4061001253 | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `73f751e711164add7b09ccbb2496ca20bd7d06a2a837bb5f1f49afd43a5ee2bc`, the `sealed_root`
of the receipt.

## Step 5 – the digest

`signed_decision.primitive` is the SHA-256 of twelve words of 32 bytes. `vms/API.md`, "Verifying
a decision", recipe 1, gives the table of the words and the three rules for a decimal. Read that
recipe before this command. For the example:

```bash
{ printf '%s' 0cc8e4496eb749bc89e798a8fa23644100000000000000000000000000000000; printf '%064x' 1; printf '%064x' 1; printf '%s' ec2681c1510100addbdf67d1a515aee99059f9da678cc1a529bf1efe8db827bb; printf '%s' 73f751e711164add7b09ccbb2496ca20bd7d06a2a837bb5f1f49afd43a5ee2bc; printf '%064x' 5000; printf '%s' 68656164636f756e740000000000000000000000000000000000000000000000; printf '%064x' 5000; printf '%064x' 35000; printf '%064x' 10000; printf '%064x' 1; printf '%s' 7061737365640000000000000000000000000000000000000000000000000000; } | xxd -r -p | sha256sum | cut -d' ' -f1
```

It prints `3ee89b1957cb0de112850c8ddcbfdb083ff3dcc7080896f55319c24d6250bff3`, the
`signed_decision.primitive` of the receipt.

The twelve words are the motion, the kind `1`, the version, `roster_root`, `sealed_root`, the
threshold `0.5000`, `headcount`, the quorum threshold `0.5000`, the tallies `3.5000` and
`1.0000`, `quorum_met` and `passed`.

## Step 6 – the signature and the chain

`sha256sum` cannot do the last two checks.

- **The signature.** `signed_decision.signature` is a secp256k1 signature over the digest of
  step 5. `vms/verifier.py` recovers the signer. Recipe 1 of `vms/API.md` gives the envelope.
- **The chain.** The contract holds the same digest in a slot that accepts one write. Recipe 2
  of `vms/API.md` reads it with one `eth_call`. `vms/verifier.sh` does the same with three more
  arguments, and the `/verify` page does it in the browser.

Get the contract address from the operator or from the README. Do not take it from the file.

## What the steps prove

Steps 1–5 check the ballot's inclusion path against the supplied root and rebuild the decision
digest. Step 6 checks the signature against a trusted signer and can confirm the anchor with a
chain read. They do not prove the sum of the ballots. A receipt is not a recount.

The signature does not cover `leaf_index` and `leaf_count`. Two positions can give the same
root: index 2 of 3 and index 1 of 2 fold in the same way. A receipt therefore does not prove the
position of the ballot in the list.

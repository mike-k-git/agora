# Rebuild a receipt by hand

A receipt proves that the ballot of one unit is in the sealed result. This file shows each hash
of that proof and the reason for each step. A resident can check a receipt locally with common
shell tools. The signature check of step 6 also needs Python. The example is
`vms/receipt-example.json`, a receipt from a test run on Fuji (#414). The database of that run no
longer exists. A downloaded receipt includes the unit ID and ballot choice.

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

The example is a download too. Run each command from the root of the repository, and extract its
receipt in the same way:

```bash
jq -e .receipt vms/receipt-example.json > r.json
```

The table below holds the values of the example. The ballot is at index 0 of 4. The index starts
at 0. The VMS wrote the digest into the seal slot of the contract in the Fuji transaction
[`1352a622…e5d8`](https://testnet.snowtrace.io/tx/0x1352a622d83fd37a7c8915c585e7e547781c7551e586a57c032c39cddd05e5d8?chainid=43113).

| Field | Value |
| --- | --- |
| `motion_id` | `ad42c6e5-c68e-4601-9a12-e6e937fd0d4b` |
| `unit_id` | `29b659da-4f9b-4fa4-ba58-bce969661ed1` |
| `choice` | `yes` |
| `weight` | `1.0000` |
| `salt` | `bd0947dbcce303c3d91a9be29db4ac23aa15a66cfc73ecf54897683ba47cf335` |
| `leaf_index`, `leaf_count` | `0`, `4` |
| `merkle_path[0]` | `324e1f6e07813a22ea483580d8dc8475d844f4a61c45eb4f781fd16e96d27289` |
| `merkle_path[1]` | `9633e1fef5dc90809cc1f90e04c81703d6b2256c79d0b3b9b109df42b80c3c93` |
| `sealed_root` | `7703750357ea77492519f6262e4da7abc3924d00ad9ae536b8b8ad82610abfd2` |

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
{ printf '%s' 29b659da-4f9b-4fa4-ba58-bce969661ed1; printf '%s' bd0947dbcce303c3d91a9be29db4ac23aa15a66cfc73ecf54897683ba47cf335 | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `241520b24fd1991cc14bc66af8bbecf3d80c01c6fdb2e094f91cc86c405525de`. Step 3 uses this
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
{ printf '%s' 00 | xxd -r -p; printf '%s' ad42c6e5-c68e-4601-9a12-e6e937fd0d4b; printf '%s' 241520b24fd1991cc14bc66af8bbecf3d80c01c6fdb2e094f91cc86c405525de | xxd -r -p; printf '%s' yes; printf '%s' 1.0000; } | sha256sum | cut -d' ' -f1
```

It prints `07ee6c5ed486da006f776faff2a0639f627948a5543f0a8b77eda813c7ac34df`.

## Step 4 – fold the path to the root

**Why.** This step proves that the sealed tree holds the leaf. The verifier hashes the leaf with
its sibling on each level, until a level holds one hash. That hash must equal `sealed_root`.

A node is the SHA-256 of the byte `0x01`, the left child and the right child. The two prefixes
are those of RFC 6962. A leaf hash therefore never passes as a node hash.

### The tree of the example

The VMS sorts the leaves by their hash before it builds the tree. The index therefore does not
give the order of the votes.

```
level 2           sealed_root = node(h1, B)
                  /                       \
level 1   h1 = node(leaf 0, A)     B = node(leaf 2, leaf 3)
            /         \               /         \
level 0   leaf 0    A = leaf 1     leaf 2     leaf 3
          ^ the receipt
```

Level 0 holds four leaves in two pairs. The receipt is leaf 0, and its sibling `A` is on the
right. On level 1, the sibling of `h1` is `B`, also on the right. `merkle_path` holds `A`, then
`B`. The receipt does not show leaf 2 or leaf 3.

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

- Level 0: `i` is 0, which is even, and `n` is 4. `h` becomes the node of `h` and `A`. Then `i`
  is 0 and `n` is 2.
- Level 1: `i` is 0, which is even, and `n` is 2. `h` becomes the node of `h` and `B`. Then `n`
  is 1.

Level 0, the node of the leaf and `A`:

```bash
{ printf '%s' 01 | xxd -r -p; printf '%s' 07ee6c5ed486da006f776faff2a0639f627948a5543f0a8b77eda813c7ac34df | xxd -r -p; printf '%s' 324e1f6e07813a22ea483580d8dc8475d844f4a61c45eb4f781fd16e96d27289 | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `2848a57e88c9ac4dea1a50e9224c669bd27d510b4c2dc2f0a7fbbedc01380d3f`, the node `h1`.

Level 1, the node of `h1` and `B`:

```bash
{ printf '%s' 01 | xxd -r -p; printf '%s' 2848a57e88c9ac4dea1a50e9224c669bd27d510b4c2dc2f0a7fbbedc01380d3f | xxd -r -p; printf '%s' 9633e1fef5dc90809cc1f90e04c81703d6b2256c79d0b3b9b109df42b80c3c93 | xxd -r -p; } | sha256sum | cut -d' ' -f1
```

It prints `7703750357ea77492519f6262e4da7abc3924d00ad9ae536b8b8ad82610abfd2`, the `sealed_root`
of the receipt.

### A larger tree

This picture does not hold real values. It shows six leaves, with the receipt at index 4.

```
level 3                  sealed_root = node(B, h1)
                        /                        \
level 2         B = node(0..3)                    h1
                /           \                      |
level 1    node(0,1)     node(2,3)          h1 = node(4, A)
            /    \        /    \               /       \
level 0    0      1      2      3             4       A = 5
                                              ^ the receipt
```

`merkle_path` is `[A, B]`. The verifier computes `h1` and the root. On level 1, `h1` does not have
a sibling. It moves up to level 2 unchanged, and the path does not hold an element for level 1.

- Level 0: `i` is 4, which is even, and `n` is 6. `h1` is the node of the leaf and `A`. Then `i`
  is 2 and `n` is 3.
- Level 1: `i` is 2, which is even, and `i + 1` equals `n`. Rule 1 moves `h1` up unchanged. Then
  `i` is 1 and `n` is 2.
- Level 2: `i` is 1, which is odd. The root is the node of `B` and `h1`. Then `n` is 1.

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
| 1 | `motion_id` | uuid | `ad42c6e5-c68e-…` | `ad42c6e5c68e46019a12e6e937fd0d4b` and 32 zeros |
| 2 | the kind, `1` for the seal slot | integer | `1` | `printf '%064x' 1` |
| 3 | `signed_decision.preimage_version` | integer | `1` | `printf '%064x' 1` |
| 4 | `roster_root`, the root of the units, the weights and the policy at OPEN | hash | `78d5a65f…` | as it is |
| 5 | `sealed_root`, the root of step 4 | hash | `77037503…` | as it is |
| 6 | `threshold` | decimal | `0.5000` | `printf '%064x' 5000` |
| 7 | `quorum_basis` | text | `headcount` | `68656164636f756e74` and 46 zeros |
| 8 | `quorum_threshold` | decimal | `0.5000` | `printf '%064x' 5000` |
| 9 | `tally_yes` | decimal | `3.0000` | `printf '%064x' 30000` |
| 10 | `tally_no` | decimal | `1.0000` | `printf '%064x' 10000` |
| 11 | `quorum_met` | integer | `true` | `printf '%064x' 1` |
| 12 | `outcome` | text | `passed` | `706173736564` and 52 zeros |

The command writes the twelve words in this order. `xxd -r -p` turns them into 384 bytes.
`sha256sum` hashes the bytes.

```bash
{ printf '%s' ad42c6e5c68e46019a12e6e937fd0d4b00000000000000000000000000000000; printf '%064x' 1; printf '%064x' 1; printf '%s' 78d5a65f7d9ab9a8170a8f1eb446b89775606f0db61d63ee0632b334f4b83946; printf '%s' 7703750357ea77492519f6262e4da7abc3924d00ad9ae536b8b8ad82610abfd2; printf '%064x' 5000; printf '%s' 68656164636f756e740000000000000000000000000000000000000000000000; printf '%064x' 5000; printf '%064x' 30000; printf '%064x' 10000; printf '%064x' 1; printf '%s' 7061737365640000000000000000000000000000000000000000000000000000; } | xxd -r -p | sha256sum | cut -d' ' -f1
```

It prints `1c6854f90832da19efbc81eeaeec70c75e9d64ae86c71c7487c4cef3d2d50325`, the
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
contract address and the chain id of the Fuji deployment. For the example, the contract is
`0x44B93c194EEa884bf963f19298f5E7F939DCc1B9` and the chain id is 43113. The writer is
`0xd5b953d7b4Dc5EEf1085C087D1Ca5A0282A57626`, the EIP-55 form of the address in
`docs/RUNBOOK.md`. The envelope of the example names the same three values.

- **The signature.** `signed_decision.signature` is a secp256k1 signature over the EIP-191
  envelope of the digest of step 5. With `--signer`, `vms/verifier.py` verifies the signature
  against a trusted address. Set `TRUSTED_SIGNER` to the writer address of the contract, in its
  EIP-55 checksum form. Recipe 1 of `vms/API.md` gives the EIP-191 envelope.

  ```bash
  TRUSTED_SIGNER=0xd5b953d7b4Dc5EEf1085C087D1Ca5A0282A57626
  python3 vms/verifier.py r.json --signer "$TRUSTED_SIGNER"
  ```

  For the example, the command prints three lines and exits 0. This check runs offline.

  ```text
  PASS -- Sealed root match
  PASS -- Digest match
  PASS -- Signature match
  ```
- **The chain.** The contract holds the same digest in its seal slot, which accepts one write.
  Only the writer of the contract can write it. Recipe 2 of `vms/API.md` reads the slot with one
  `eth_call`. `vms/verifier.sh` does the same with three more arguments. `vms/verifier.py` does it
  with `--rpc`, `--contract` and `--chain-id` in place of `--signer`. The `/verify` page does it
  in the browser.

  With the values of the example, both commands read the public Fuji RPC. `vms/verifier.py` prints
  five lines and exits 0.

  ```bash
  python3 vms/verifier.py r.json --rpc https://api.avax-test.network/ext/bc/C/rpc --contract 0x44B93c194EEa884bf963f19298f5E7F939DCc1B9 --chain-id 43113
  ```

  ```text
  PASS -- Sealed root match
  PASS -- Digest match
  PASS -- Chain id match
  PASS -- Signature match
  PASS -- Commitment match
  ```
  `vms/verifier.sh` prints one line and exits 0.

  ```bash
  bash vms/verifier.sh "$(cat r.json)" https://api.avax-test.network/ext/bc/C/rpc 0x44B93c194EEa884bf963f19298f5E7F939DCc1B9 43113
  ```

  ```text
  sealed root, digest and on-chain commitment are verified
  ```

## What the steps prove

Steps 1–4 compare the inclusion path of the ballot with the supplied root. Step 5 rebuilds the
decision digest. Step 6 verifies the signature against a trusted signer. A chain read also
compares the anchor with the rebuilt digest. The steps do not prove the sum of the ballots. A
receipt is not a recount.

The signature does not cover `leaf_index` and `leaf_count`. Two positions can give the same
root. Index 2 of 3 and index 1 of 2 fold in the same way. A receipt therefore does not prove the
position of the ballot in the list.

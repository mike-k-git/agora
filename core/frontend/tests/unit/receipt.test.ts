/* eslint-disable @typescript-eslint/no-explicit-any -- the tests mutate JSON into shapes the schema rejects */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  parseEnvelope,
  commitment,
  ballotLeaf,
  foldPath,
  scaled,
  decisionDigest,
  recoverSigner,
  checkOffline,
} from "@/lib/receipt/verify";
import { readFileSync } from "node:fs";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

function validEnvelope(): any {
  return {
    receipt: {
      motion_id: "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e",
      unit_id: "674d9051-de44-48a2-970d-b76e506a4567",
      choice: "yes",
      weight: "1.0000",
      salt: "ab".repeat(32),
      leaf_index: 0,
      leaf_count: 1,
      merkle_path: [],
      signed_decision: {
        primitive: "ab".repeat(32),
        signature: "cd".repeat(65),
        preimage_version: 1,
      },
      sealed_root: "ab".repeat(32),
      roster_root: "ab".repeat(32),
      threshold: "0.5000",
      quorum_basis: "headcount",
      quorum_threshold: "0.5000",
      tally_yes: "1.0000",
      tally_no: "0.0000",
      quorum_met: true,
      outcome: "passed",
    },
    anchored_tx: "ef".repeat(32),
    chain_id: 31337,
    contract: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    writer: "0x1111111111111111111111111111111111111111",
  };
}

describe("parseEnvelope", () => {
  test("accepts a valid envelope", () => {
    const result = parseEnvelope(JSON.stringify(validEnvelope()));
    if (typeof result === "string") assert.fail(result);
    assert.equal(result.receipt.choice, "yes");
  });

  test("bad JSON", () => {
    assert.equal(parseEnvelope("{"), "malformed");
  });

  test("accepts a leading zero", () => {
    const e = validEnvelope();
    e.receipt.weight = "01.0000";
    e.receipt.tally_yes = "02.5000";
    assert.equal(typeof parseEnvelope(JSON.stringify(e)), "object");
  });

  const cases: [string, (e: any) => void, string][] = [
    [
      "missing key",
      (e) => {
        delete e.receipt.salt;
      },
      "malformed",
    ],
    [
      "extra key in receipt",
      (e) => {
        e.receipt.extra = 1;
      },
      "malformed",
    ],
    [
      "extra key in envelope",
      (e) => {
        e.extra = 1;
      },
      "malformed",
    ],
    [
      "upper-case motion_id",
      (e) => {
        e.receipt.motion_id = e.receipt.motion_id.toUpperCase();
      },
      "malformed",
    ],
    [
      "withdrawn choice",
      (e) => {
        e.receipt.choice = "withdrawn";
      },
      "malformed",
    ],
    [
      "short decimal",
      (e) => {
        e.receipt.weight = "250.00";
      },
      "malformed",
    ],
    [
      "zero threshold, padded",
      (e) => {
        e.receipt.threshold = "00.0000";
      },
      "malformed",
    ],
    [
      "index equals count",
      (e) => {
        e.receipt.leaf_index = 1;
      },
      "malformed",
    ],
    [
      "upper-case hex",
      (e) => {
        e.receipt.salt = "AB".repeat(32);
      },
      "malformed",
    ],
    [
      "anchored_tx with 0x",
      (e) => {
        e.anchored_tx = "0x" + "ef".repeat(32);
      },
      "malformed",
    ],
    [
      "version 2",
      (e) => {
        e.receipt.signed_decision.preimage_version = 2;
      },
      "unsupported_version",
    ],
    [
      "version 2 and missing key",
      (e) => {
        delete e.receipt.salt;
        e.receipt.signed_decision.preimage_version = 2;
      },
      "malformed",
    ],
    [
      "zero threshold",
      (e) => {
        e.receipt.threshold = "0.0000";
      },
      "malformed",
    ],
  ];

  for (const [name, change, expected] of cases)
    test(name, () => {
      const e = validEnvelope();
      change(e);
      assert.equal(parseEnvelope(JSON.stringify(e)), expected);
    });
});

const VECTORS = new URL("../../../../contracts/vms/0.5.0/vectors/", import.meta.url);

const leafVectors: any = JSON.parse(readFileSync(new URL("leaf_vectors.json", VECTORS), "utf-8"));

describe("leaf hashes", () => {
  for (const [i, v] of leafVectors.commitment.entries()) {
    test(`commitment[${i}]`, () => {
      assert.equal(bytesToHex(commitment(v.unit_id, v.salt_hex)), v.expected_hex);
    });
  }

  for (const [i, v] of leafVectors.node.entries()) {
    test(`node[${i}]`, () => {
      const r = foldPath(hexToBytes(v.left_hex), 0, 2, [hexToBytes(v.right_hex)]);
      if (r === null) assert.fail("foldPath returned null");
      assert.equal(bytesToHex(r), v.expected_hex);
    });
  }

  for (const [i, v] of leafVectors.ballot_leaf.entries()) {
    test(`ballot_leaf[${i}] ${v.choice} ${v.weight}`, () => {
      const weight = Number(v.weight).toFixed(4);
      assert.equal(
        bytesToHex(ballotLeaf(v.motion_id, hexToBytes(v.commitment_hex), v.choice, weight)),
        v.expected_hex,
      );
    });
  }

  for (const [i, v] of leafVectors.verify_inclusion.entries()) {
    test(`verify_inclusion[${i}] index ${v.leaf_index} of ${v.leaf_count}`, () => {
      const r = foldPath(
        hexToBytes(v.leaf_hex),
        v.leaf_index,
        v.leaf_count,
        v.path.map(hexToBytes),
      );
      if (r === null) assert.fail("foldPath returned null");
      assert.equal(bytesToHex(r), v.root_hex);
    });
  }
});

describe("foldPath rejects a bad shape", () => {
  test("index equals count", () => {
    assert.equal(foldPath(hexToBytes("ab".repeat(32)), 1, 1, []), null);
  });

  test("count 0", () => {
    assert.equal(foldPath(hexToBytes("ab".repeat(32)), 0, 0, []), null);
  });

  const v = leafVectors.verify_inclusion[1];
  const leaf = hexToBytes(v.leaf_hex),
    path = v.path.map(hexToBytes);
  test("vector index 0 with the last path item dropped", () => {
    assert.equal(foldPath(leaf, v.leaf_index, v.leaf_count, path.slice(0, -1)), null);
  });

  test("vector index 0 with one extra path item", () => {
    assert.equal(foldPath(leaf, v.leaf_index, v.leaf_count, [...path, path[0]]), null);
  });
});

const digestVectors: any = JSON.parse(
  readFileSync(new URL("digest_vectors.json", VECTORS), "utf8"),
);

describe("decision digest", () => {
  test("scaled 2.5000", () => {
    assert.equal(scaled("2.5000"), BigInt("25000"));
  });

  test("scaled at the limit", () => {
    assert.equal(scaled("1844674407370955.1615"), BigInt(2) ** BigInt(64) - BigInt(1));
  });

  for (const [i, v] of digestVectors.rejected_decimal.entries()) {
    test(`rejected_decimal[${i}] ${v.value}`, () => {
      assert.equal(scaled(v.value), null);
    });
  }

  for (const [i, v] of digestVectors.decision_digest.entries()) {
    test(`decision_digest[${i}]`, () => {
      const r: any = {
        ...v,
        signed_decision: { preimage_version: v.preimage_version },
      };
      assert.equal(decisionDigest(r), v.expected_hex);
    });
  }

  test("a tally of 2^64 gives no digest", () => {
    const r: any = { ...digestVectors.decision_digest[0], tally_yes: "1844674407370955.1616" };
    assert.equal(decisionDigest(r), null);
  });
});

describe("signer recovery", () => {
  const v = digestVectors.signature[0];
  const rs = v.signature_hex.slice(0, 128);

  test("signature vector", () => {
    assert.equal(recoverSigner(v.digest_hex, v.signature_hex), v.signer.toLowerCase());
  });

  test("v as 0", () => {
    assert.equal(recoverSigner(v.digest_hex, rs + "00"), v.signer.toLowerCase());
  });

  test("v as 0x1d", () => {
    assert.equal(recoverSigner(v.digest_hex, rs + "1d"), null);
  });

  test("r of zero", () => {
    assert.equal(recoverSigner(v.digest_hex, "00".repeat(32) + v.signature_hex.slice(64)), null);
  });

  test("another digest", () => {
    assert.notEqual(recoverSigner("00".repeat(32), v.signature_hex), null);
    assert.notEqual(recoverSigner("00".repeat(32), v.signature_hex), v.signer.toLowerCase());
  });
});

const FIXTURE = readFileSync(new URL("fixtures/receipt-3-units.json", import.meta.url), "utf8");
const KEY0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";

function offline(text: string) {
  const env = parseEnvelope(text);
  if (typeof env === "string") assert.fail(env);
  return checkOffline(env);
}

type Cls = "ballot" | "both" | "digest" | "primitive" | "signer";

const EXPECT: Record<Cls, { ballot: boolean; digestOk: boolean; signerOk: boolean }> = {
  ballot: { ballot: false, digestOk: true, signerOk: true },
  both: { ballot: false, digestOk: false, signerOk: false },
  digest: { ballot: true, digestOk: false, signerOk: false },
  primitive: { ballot: true, digestOk: false, signerOk: true },
  signer: { ballot: true, digestOk: true, signerOk: false },
};

describe("the real receipt", () => {
  test("passes offline", () => {
    const checked = offline(FIXTURE);
    assert.equal(checked.ballot, true);
    assert.equal(checked.digestOk, true);
    assert.equal(checked.signer, KEY0);
  });

  test("white space and key order", () => {
    let e = JSON.parse(FIXTURE);
    e.receipt = Object.fromEntries(Object.entries(e.receipt).reverse());
    e = Object.fromEntries(Object.entries(e).reverse());
    const checked = offline(JSON.stringify(e, null, 2));
    assert.equal(checked.ballot, true);
    assert.equal(checked.digestOk, true);
    assert.equal(checked.signer, KEY0);
  });

  test("a tally of 2^64 gives no signer", () => {
    const e = JSON.parse(FIXTURE);
    e.receipt.tally_yes = "1844674407370955.1616";
    assert.deepEqual(offline(JSON.stringify(e)), {
      ballot: true,
      digest: null,
      digestOk: false,
      signer: null,
    });
  });

  const flip = (s: string, i: number): string => {
    return s.slice(0, i) + (s[i] === "0" ? "1" : "0") + s.slice(i + 1);
  };

  const cases: [string, (r: any) => void, Cls][] = [
    [
      "unit_id digit",
      (r) => {
        r.unit_id = flip(r.unit_id, r.unit_id.length - 1);
      },
      "ballot",
    ],
    [
      "salt digit",
      (r) => {
        r.salt = flip(r.salt, 0);
      },
      "ballot",
    ],
    [
      "choice",
      (r) => {
        r.choice = r.choice === "yes" ? "no" : "yes";
      },
      "ballot",
    ],
    [
      "weight digit",
      (r) => {
        r.weight = "2.5001";
      },
      "ballot",
    ],
    [
      "path item digit",
      (r) => {
        r.merkle_path[0] = flip(r.merkle_path[0], 0);
      },
      "ballot",
    ],
    [
      "leaf_index",
      (r) => {
        r.leaf_index = 1;
      },
      "ballot",
    ],
    [
      "leaf_count",
      (r) => {
        r.leaf_count = 4;
      },
      "ballot",
    ],
    [
      "motion_id digit",
      (r) => {
        r.motion_id = flip(r.motion_id, r.motion_id.length - 1);
      },
      "both",
    ],
    [
      "sealed_root digit",
      (r) => {
        r.sealed_root = flip(r.sealed_root, 0);
      },
      "both",
    ],
    [
      "roster_root digit",
      (r) => {
        r.roster_root = flip(r.roster_root, 0);
      },
      "digest",
    ],
    [
      "threshold",
      (r) => {
        r.threshold = "0.5001";
      },
      "digest",
    ],
    [
      "quorum_basis",
      (r) => {
        r.quorum_basis = "weight";
      },
      "digest",
    ],
    [
      "quorum_threshold",
      (r) => {
        r.quorum_threshold = "0.5001";
      },
      "digest",
    ],
    [
      "tally_yes digit",
      (r) => {
        r.tally_yes = "3.5001";
      },
      "digest",
    ],
    [
      "tally_no digit",
      (r) => {
        r.tally_no = "1.0001";
      },
      "digest",
    ],
    [
      "quorum_met",
      (r) => {
        r.quorum_met = !r.quorum_met;
      },
      "digest",
    ],
    [
      "outcome",
      (r) => {
        r.outcome = "failed";
      },
      "digest",
    ],
    [
      "primitive digit",
      (r) => {
        r.signed_decision.primitive = flip(r.signed_decision.primitive, 0);
      },
      "primitive",
    ],
    [
      "signature digit",
      (r) => {
        r.signed_decision.signature = flip(r.signed_decision.signature, 0);
      },
      "signer",
    ],
  ];

  for (const [name, change, expected] of cases)
    test(name, () => {
      const e = JSON.parse(FIXTURE);
      change(e.receipt);
      const o = offline(JSON.stringify(e));
      assert.deepEqual(
        { ballot: o.ballot, digestOk: o.digestOk, signerOk: o.signer === KEY0 },
        EXPECT[expected],
      );
    });
});

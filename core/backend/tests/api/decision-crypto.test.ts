import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { encodeDecisionPreimage, InvalidDecisionEvidenceError, rebuildDecisionDigest, rebuildFrozenDecisionRosterRoot,
  recoverDecisionSigner, scaledDecisionDecimal } from "../../src/modules/motions/decision-crypto";
import { digestFields, makeContext, makeTally, signDigest, testWriter } from "../helpers/decision-verifier-fixture";

// Published API 0.5.0 recipe 1 worked example, not a newly invented provider vector.
const worked = { motion_id: "a11ed189-d332-4163-8362-3e76ed33c249", outcome: "passed", tally_yes: "2.5000", tally_no: "0.0000",
  quorum_met: true, sealed_root: "bc4d6d77e8d074e2b520f265add66726c4689ee35f2ef5e2fa00c6989f86e895",
  signed_decision: { preimage_version: 1 }, roster_root: "ff5c7ae7c833085492adaacff92bfa2ab59e3db8363fe3b8a0b7a4c4b51a35f1",
  threshold: "0.5000", quorum_basis: "weight", quorum_threshold: "0.5000" };
const workedDigest = "54ccc83c5f37e8242053a7cb0a1e443a5678638a12526c9d0b33f938dcf5aa55";
const workedSignature = "abb672e229b3c56f7e433966539d6e508402b3e2deff9bb30e0101178f03644675fc5d6627b11f4e612c357ca9560ce09d89a6fef44c5b88ed9f2d44bc8e1f661c";

test("decision crypto reproduces published 384-byte ABI digest and known EIP-191 signer", () => {
  const encoded = encodeDecisionPreimage(worked);
  assert.equal(encoded.length, 384); assert.equal(Buffer.from(encoded.subarray(0, 32)).toString("hex"), "a11ed189d332416383623e76ed33c249" + "0".repeat(32));
  assert.equal(rebuildDecisionDigest(worked), workedDigest);
  assert.equal(createHash("sha256").update(encoded).digest("hex"), workedDigest);
  assert.equal(recoverDecisionSigner(workedDigest, workedSignature), "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");
});

test("decision crypto parses exact decimals through uint64 without floating point or separator-deletion aliases", () => {
  assert.equal(scaledDecisionDecimal("1844674407370955.1615"), (1n << 64n) - 1n);
  assert.equal(scaledDecisionDecimal("2.5000"), 25000n);
  const encoded = encodeDecisionPreimage({ ...worked, tally_yes: "1844674407370955.1615" });
  assert.equal(Buffer.from(encoded.subarray(8 * 32, 9 * 32)).toString("hex"), "0".repeat(48) + "ff".repeat(8));
  for (const value of ["1844674407370955.1616", "250.00", "2.50000", "2.500", "2e0", "-1.0000", " 1.0000", 2.5, "1".repeat(1000)]) {
    assert.throws(() => scaledDecisionDecimal(value), InvalidDecisionEvidenceError);
  }
});

test("decision crypto signs/rebuilds each kind/version/enum/bool and policy word, never UTF-8 hashes or packed UUIDs", () => {
  const fields = digestFields(makeTally(makeContext())), original = rebuildDecisionDigest(fields);
  for (const patch of [{ motion_id: "00000000-0000-4000-8000-000000000004" }, { roster_root: "44".repeat(32) },
    { sealed_root: "55".repeat(32) }, { threshold: "0.6000" }, { quorum_basis: "weight" }, { quorum_threshold: "0.2500" },
    { tally_yes: "1.0000" }, { tally_no: "2.0000" }, { quorum_met: false }, { outcome: "failed" }]) {
    assert.notEqual(rebuildDecisionDigest({ ...fields, ...patch }), original);
  }
  for (const patch of [{ signed_decision: { preimage_version: 2 } }, { kind: 0 }, { outcome: "abstain" }, { quorum_met: 1 }, { quorum_basis: "HEADCOUNT" }]) {
    assert.throws(() => rebuildDecisionDigest({ ...fields, ...patch }), InvalidDecisionEvidenceError);
  }
});

test("decision crypto recovery supports Ethereum v and normalized recovery bits but rejects malformed signatures", () => {
  const digest = rebuildDecisionDigest(digestFields(makeTally(makeContext()))), signature = signDigest(digest);
  assert.equal(recoverDecisionSigner(digest, signature), testWriter);
  const normalized = signature.slice(0, -2) + (parseInt(signature.slice(-2), 16) - 27).toString(16).padStart(2, "0");
  assert.equal(recoverDecisionSigner(digest, normalized), testWriter);
  for (const invalid of [signature.slice(2), "0".repeat(130), signature.slice(0, -2) + "23", "zz".repeat(65)]) {
    assert.throws(() => recoverDecisionSigner(digest, invalid), InvalidDecisionEvidenceError);
  }
  assert.notEqual(recoverDecisionSigner("33".repeat(32), signature), testWriter);
});

test("decision roster root uses distinct frozen units, policy leaf, sorted bytes and odd promotion against node crypto oracle", () => {
  const context = makeContext(); context.units.pop(); // two units + policy = odd level
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
  const leaves = [
    ...context.units.map((u) => sha(Buffer.concat([Buffer.from([2]), Buffer.from(context.motionId + u.unitId + u.weight)]))),
    sha(Buffer.concat([Buffer.from([3]), Buffer.from(context.motionId + context.threshold + context.quorumBasis + context.quorumThreshold)])),
  ].sort(Buffer.compare);
  const expected = sha(Buffer.concat([Buffer.from([1]), sha(Buffer.concat([Buffer.from([1]), leaves[0]!, leaves[1]!])), leaves[2]!])).toString("hex");
  assert.equal(rebuildFrozenDecisionRosterRoot(context), expected);
  assert.equal(rebuildFrozenDecisionRosterRoot({ ...context, units: [...context.units].reverse() }), expected);
  assert.notEqual(rebuildFrozenDecisionRosterRoot({ ...context, threshold: "0.6000" }), expected);
  assert.throws(() => rebuildFrozenDecisionRosterRoot({ ...context, units: [context.units[0]!, context.units[0]!] }), InvalidDecisionEvidenceError);
});

test("decision decimal leading zeroes preserve numeric words and original roster preimages", () => {
  assert.equal(scaledDecisionDecimal("0".repeat(40)+"1844674407370955.1615"), (1n<<64n)-1n);
  assert.throws(()=>scaledDecisionDecimal("0001844674407370955.1616"), InvalidDecisionEvidenceError);
  assert.equal(rebuildDecisionDigest({...worked,tally_yes:"02.5000"}),rebuildDecisionDigest({...worked,tally_yes:"2.5000"}));
  const c=makeContext(); const root=rebuildFrozenDecisionRosterRoot(c);
  c.units[0]!.weight="02.5000";
  assert.notEqual(rebuildFrozenDecisionRosterRoot(c),root);
  assert.throws(()=>rebuildDecisionDigest({...worked,threshold:"00.0000"}),InvalidDecisionEvidenceError);
});

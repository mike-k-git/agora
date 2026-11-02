import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { encodeDecisionPreimage, InvalidDecisionEvidenceError, rebuildDecisionDigest, recoverDecisionSigner, scaledDecisionDecimal, type DecisionDigestFields } from "../../src/modules/motions/decision-crypto";

// Read the actual provider artifact. No copied fixture, inline oracle result,
// fallback path or skipped test when the prerequisite is absent.
const vectors = JSON.parse(readFileSync(resolve(__dirname, "../../../../contracts/vms/0.5.0/vectors/digest_vectors.json"), "utf8")) as {
  decision_digest: Array<Omit<DecisionDigestFields, "signed_decision"> & { kind: number; preimage_version: number; expected_hex: string }>;
  signature: Array<{ digest_hex: string; signature_hex: string; signer: string }>;
  rejected_decimal: Array<{ value: string; rule: number }>;
};
assert.deepEqual(Object.keys(vectors).sort(), ["decision_digest", "rejected_decimal", "roster_digest", "signature"]);
assert.ok(vectors.decision_digest.some(row=>row.tally_yes === "02.5000"));
assert.ok(vectors.decision_digest.some(row=>row.tally_yes === "1844674407370955.1615"));
assert.ok(vectors.signature.length > 0);
assert.deepEqual(vectors.rejected_decimal.map(row=>row.value).sort(), ["1844674407370955.1616", "2.50000", "250.00"]);
for (const [i,row] of vectors.decision_digest.entries()) test(`canonical decision digest ${i}`,()=>{
  assert.equal(row.kind,1);
  const {motion_id,roster_root,sealed_root,threshold,quorum_basis,quorum_threshold,tally_yes,tally_no,quorum_met,outcome}=row;
  const fields={motion_id,roster_root,sealed_root,threshold,quorum_basis,quorum_threshold,tally_yes,tally_no,quorum_met,outcome,signed_decision:{preimage_version:row.preimage_version}};
  assert.equal(encodeDecisionPreimage(fields).length,384);
  assert.equal(rebuildDecisionDigest(fields),row.expected_hex);
});
for (const [i,row] of vectors.signature.entries()) test(`canonical decision signature ${i}`,()=>{
  assert.equal(row.digest_hex,vectors.decision_digest[0]!.expected_hex);
  assert.equal(recoverDecisionSigner(row.digest_hex,row.signature_hex),row.signer.toLowerCase());
});
for (const [i,row] of vectors.rejected_decimal.entries()) test(`canonical rejected decimal ${i} (rule ${row.rule})`,()=>{
  assert.throws(()=>scaledDecisionDecimal(row.value),InvalidDecisionEvidenceError);
});

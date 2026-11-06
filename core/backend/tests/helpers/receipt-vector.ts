import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { receiptEnvelopeSchema } from "../../src/modules/motions/receipt-evidence";

export function receiptVector() {
  // Existing browser consumer vector with an odd promotion and real signature.
  const vector = JSON.parse(readFileSync(resolve(__dirname, "../../../frontend/tests/unit/fixtures/receipt-3-units.json"), "utf8"));
  return receiptEnvelopeSchema.parse({
    ...vector, contract: vector.contract.toLowerCase(), writer: vector.writer.toLowerCase(),
  });
}

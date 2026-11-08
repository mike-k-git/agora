import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { receiptEnvelopeSchema } from "../../src/modules/motions/receipt-evidence";

export function receiptVector() {
  // Copy of the browser consumer vector with an odd promotion and real signature.
  // Kept inside Core so both Core test images can read it without the frontend tree.
  const vector = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/receipt-3-units.json"), "utf8"));
  return receiptEnvelopeSchema.parse({
    ...vector, contract: vector.contract.toLowerCase(), writer: vector.writer.toLowerCase(),
  });
}

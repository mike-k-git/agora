import { z } from "zod";

import { receiptSchema, type Receipt } from "./receipt-evidence";

const contextSchema = z.strictObject({ motionId: z.uuid(), unitId: z.uuid() });
const missingBallot = z.strictObject({ detail: z.literal("unit never voted or withdrew") });
export type VmsReceiptRead =
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "missing" }
  | { kind: "unavailable" };

export interface VmsReceiptClient {
  read(target: { motionId: string; unitId: string }): Promise<VmsReceiptRead>;
}

import { createVmsServiceRead } from "../vms-service-read";
export function createVmsReceiptClient(options: {
  baseUrl: string; privateKeyBase64: string; requestTimeoutMs: number;
  now?: () => Date; fetch?: typeof fetch;
}): VmsReceiptClient {
  const read = createVmsServiceRead({ ...options, maxBytes: 16_384, acceptedStatuses: [200, 404] });
  return {
    async read(context) {
      const parsed = contextSchema.safeParse(context);
      if (!parsed.success) return { kind: "unavailable" };
      const { motionId, unitId } = parsed.data;
      const response = await read(`/motions/${motionId}/receipt/${unitId}`);
      if (!response) return { kind: "unavailable" };
      if (response.status === 404) {
        return missingBallot.safeParse(response.body).success ? { kind: "missing" } : { kind: "unavailable" };
      }
      const receipt = receiptSchema.safeParse(response.body);
      return receipt.success ? { kind: "receipt", receipt: receipt.data } : { kind: "unavailable" };
    },
  };
}

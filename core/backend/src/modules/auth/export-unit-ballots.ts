import { z } from "zod";

import { exactWeight } from "../motions/receipt-evidence";
import { createVmsServiceRead } from "../vms-service-read";
import type { AuthenticatedRequest } from "./authenticate";

const canonicalUuid = z.uuid().refine((value) => value === value.toLowerCase());
const unitBallot = z.strictObject({
  motion_id: canonicalUuid,
  unit_id: canonicalUuid,
  weight: exactWeight,
  choice: z.enum(["yes", "no", "withdrawn"]).nullable(),
  cast_at: z.iso.datetime().nullable(),
}).refine((row) => (row.choice === null) === (row.cast_at === null));
const unitBallots = z.strictObject({ unit_ballots: z.array(unitBallot) });

type UnitBallotsResult =
  | { kind: "success"; data: z.infer<typeof unitBallots> }
  | { kind: "operator" };

/** Candidate consumer for callers with verified Core authentication. */
export function createExportUnitBallotsClient(options: {
  baseUrl: string; privateKeyBase64: string; requestTimeoutMs: number;
  now?: () => Date; fetch?: typeof fetch;
}) {
  // Bound the history download. Oversized history is an incomplete export, never truncated.
  const readProvider = createVmsServiceRead({ ...options, maxBytes: 8 * 1024 * 1024, acceptedStatuses: [200] });
  return async (authentication: AuthenticatedRequest): Promise<UnitBallotsResult> => {
    const subject = canonicalUuid.safeParse(authentication.userId);
    if (!subject.success) return { kind: "operator" };
    const response = await readProvider(`/internal/v1/subjects/${subject.data}/ballots`);
    if (!response) return { kind: "operator" };
    const parsed = unitBallots.safeParse(response.body);
    return parsed.success ? { kind: "success", data: parsed.data } : { kind: "operator" };
  };
}

import { z } from "zod";

// Copies of Core's rules in core/backend/src/modules/motions/receipt-evidence.ts
// and decision-crypto.ts.
const exactWeight = z
  .string()
  .max(21)
  .regex(/^(?:0|[1-9][0-9]*)\.[0-9]{4}$/u);
const decisionRatio = z.string().regex(/^0*(?:0\.[0-9]{4}|1\.0000)$/u);
const exactRatio = decisionRatio.length(6);
const outcome = z.enum(["passed", "failed", "no_quorum"]);

export const coreResultSchema = z.strictObject({
  motionId: z.uuid(),
  status: z.enum(["CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM"]),
  outcome,
  tallyYes: exactWeight,
  tallyNo: exactWeight,
  passingThreshold: exactRatio.refine((value) => value !== "0.0000"),
  quorumBasis: z.literal("headcount"),
  quorumThreshold: exactRatio,
  quorumMet: z.boolean(),
  eligibleUnitCount: z.int().min(1).max(100_000),
  eligibleWeight: exactWeight,
  ballotUnitCount: z.int().min(0).max(100_000),
  anchor: z.strictObject({ status: z.literal("withheld") }),
});

export const receiptUnitsSchema = z.strictObject({ unitIds: z.array(z.uuid()).max(100_000) });

export type ResultFailure =
  | "accessRefused"
  | "resultPending"
  | "noResult"
  | "noReceipt"
  | "resultUnavailable"
  | "receiptUnavailable"
  | "notBuilt"
  | "signIn"
  | "invalid";

export const RESULT_ERRORS: Record<string, ResultFailure> = {
  "403 refused/access_refused": "accessRefused",
  "409 refused/result_pending": "resultPending",
  "409 refused/no_result": "noResult",
  "404 refused/no_receipt": "noReceipt",
  "503 operator/result_unavailable": "resultUnavailable",
  "503 operator/receipt_unavailable": "receiptUnavailable",
};

const coreErrorSchema = z.strictObject({ outcome: z.string(), errorCode: z.string() });

export function coreResultFailure({
  status,
  body,
}: {
  status: number;
  body: unknown;
}): ResultFailure | null {
  if (status === 400) return "invalid";
  if (status === 401) return "signIn";
  const error = coreErrorSchema.safeParse(body);
  if (error.success) {
    const failure = RESULT_ERRORS[`${status} ${error.data.outcome}/${error.data.errorCode}`];
    if (failure) return failure;
  }
  return null;
}

export const RESULT_FAILURE_STATUS: Record<ResultFailure, number> = {
  accessRefused: 403,
  resultPending: 409,
  noResult: 409,
  noReceipt: 404,
  notBuilt: 501,
  resultUnavailable: 503,
  receiptUnavailable: 503,
  signIn: 401,
  invalid: 400,
};

export type CoreResult = z.infer<typeof coreResultSchema>;

export type ReceiptUnits = z.infer<typeof receiptUnitsSchema>;

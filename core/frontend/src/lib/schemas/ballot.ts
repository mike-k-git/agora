import { z } from "zod";

/**
 * The ballot contract with Core, and what the rest of the app sees of it.
 *
 * Source: `core/backend/docs/resident-ballot-route-candidate.md` (#300), and the
 * frontend agreement recorded there. Core owns every rule: who may vote, until
 * when, and what a ballot replaces. Nothing here decides any of that.
 */

/** Yes or no. Abstaining is not a ballot in this contract. */
export const ballotChoiceSchema = z.enum(["yes", "no"]);
export type BallotChoice = z.infer<typeof ballotChoiceSchema>;

/**
 * An id that goes into a path. Core's are UUIDs and it checks them itself; the
 * demo store's are not, so this only rules out what could not be an id at all.
 */
export const ballotIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** What the browser sends the BFF, which is also exactly what Core takes. */
export const ballotCastBodySchema = z
  .object({
    /** Required: the voter picks the unit, and nothing defaults to their first one. */
    unitId: ballotIdSchema,
    /** Required: there is no default answer to a vote. */
    choice: ballotChoiceSchema,
  })
  .strict();
export type BallotCastBody = z.infer<typeof ballotCastBodySchema>;

/** What the browser sends the BFF to withdraw. Core gets the unit in its path instead. */
export const ballotWithdrawBodySchema = z.object({ unitId: ballotIdSchema }).strict();
export type BallotWithdrawBody = z.infer<typeof ballotWithdrawBodySchema>;

/**
 * Core's answer to a cast: all five fields required, and nothing else allowed.
 *
 * `salt` is here only so the shape can be checked exactly. It stops at the BFF.
 */
export const coreBallotReceiptSchema = z
  .object({
    motion_id: ballotIdSchema,
    unit_id: ballotIdSchema,
    choice: ballotChoiceSchema,
    salt: z.string().min(1),
    leaf_hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type CoreBallotReceipt = z.infer<typeof coreBallotReceiptSchema>;

/**
 * What the voter is shown after a cast, and all of it required: it is one
 * confirmation of one operation, not a reading of the current ballot. It has no
 * `salt`, and being strict, a copy that carries one is refused.
 */
export const ballotConfirmationSchema = z
  .object({
    motionId: ballotIdSchema,
    unitId: ballotIdSchema,
    choice: ballotChoiceSchema,
    leafHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type BallotConfirmation = z.infer<typeof ballotConfirmationSchema>;

export type BallotTarget = { motionId: string; unitId: string; choice: BallotChoice };

/** Core lowercases its UUIDs, so ids are compared the way it stores them. */
function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Reads Core's answer to a cast. Null when it is not a receipt for exactly what
 * was asked, because a success that cannot be read proves nothing either way.
 */
export function toBallotConfirmation(
  body: unknown,
  target: BallotTarget,
): BallotConfirmation | null {
  const receipt = coreBallotReceiptSchema.safeParse(body);
  if (!receipt.success) return null;

  const { motion_id, unit_id, choice, leaf_hash } = receipt.data;
  if (
    !sameId(motion_id, target.motionId) ||
    !sameId(unit_id, target.unitId) ||
    choice !== target.choice
  ) {
    return null;
  }
  return { motionId: motion_id, unitId: unit_id, choice, leafHash: leaf_hash };
}

/**
 * The ways a ballot can fail, as the voter has to tell them apart.
 *
 * `unknown` is the one that matters: the ballot may have been recorded, so it is
 * never reported as refused, and it is never sent again on the voter's behalf.
 * `locked` is the only one with a button to send it again: Core says the exact
 * write did not happen. A replay of anything else could overwrite a newer ballot
 * from a co-owner.
 */
export type BallotFailure =
  | "invalid"
  | "signIn"
  | "forbidden"
  | "noAccess"
  | "notOpen"
  | "locked"
  | "passExpired"
  | "unavailable"
  | "notBuilt"
  | "unknown";

/**
 * What the BFF answers for each failure, so the status alone tells the browser
 * which one it is. `locked` is 423 because 503 is `unavailable`, which must not
 * offer to send again.
 */
export const BALLOT_FAILURE_STATUS: Record<BallotFailure, number> = {
  invalid: 400,
  signIn: 401,
  forbidden: 403,
  noAccess: 403,
  notOpen: 409,
  locked: 423,
  passExpired: 428,
  notBuilt: 501,
  unknown: 502,
  unavailable: 503,
};

/** One answer from Core, or from the demo store standing in for it. */
export type CoreBallotAnswer = { status: number; body: unknown };

/** Core's whole vocabulary of ballot errors, as `status outcome/errorCode`. */
const CORE_BALLOT_ERRORS: Record<string, BallotFailure> = {
  "403 refused/access_refused": "noAccess",
  "409 refused/motion_unavailable": "notOpen",
  "409 refused/deadline_reached": "notOpen",
  "409 rejected/motion_not_open": "notOpen",
  "503 retry/lock_unavailable": "locked",
  "503 operator/ballot_unavailable": "unavailable",
  "502 unknown/ballot_outcome_unknown": "unknown",
};

const coreBallotErrorSchema = z
  .object({ outcome: z.string(), errorCode: z.string() })
  .strict();

/**
 * Names a refusal by Core. Anything outside the contract counts as unknown: an
 * answer nobody can read does not prove that nothing was written.
 */
export function coreBallotFailure({ status, body }: CoreBallotAnswer): BallotFailure {
  if (status === 400) return "invalid";
  if (status === 401) return "signIn";

  const error = coreBallotErrorSchema.safeParse(body);
  if (!error.success) return "unknown";

  const { outcome, errorCode } = error.data;
  return CORE_BALLOT_ERRORS[`${status} ${outcome}/${errorCode}`] ?? "unknown";
}

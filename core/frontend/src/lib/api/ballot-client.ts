import { api, ApiClientError } from "@/lib/api/client";
import { motionOutcomeUnknown } from "@/lib/api/motion-cache";
import type { OrgMembership } from "@/lib/api/types";
import type { Dictionary } from "@/lib/i18n";
import { browserT } from "@/lib/i18n/browser";
import {
  ballotConfirmationSchema,
  type BallotChoice,
  type BallotConfirmation,
  type BallotFailure,
} from "@/lib/schemas/ballot";

/** A unit the viewer can name on a ballot, once however many tenures point at it. */
export type BallotUnit = { unitId: string; label: string };

/**
 * The units of one building the viewer holds. A tenure with no unit id has nothing to
 * sign a ballot with, so it is left out. Whether the rest may vote is Core's to say.
 */
export function ballotUnitsIn(
  scope: OrgMembership[],
  orgId: string,
  t: Dictionary,
): BallotUnit[] {
  const units = new Map<string, BallotUnit>();
  for (const held of scope.find((building) => building.orgId === orgId)?.units ?? []) {
    if (held.unitId !== null && !units.has(held.unitId)) {
      units.set(held.unitId, {
        unitId: held.unitId,
        label: held.unit ?? t.common.notAvailable,
      });
    }
  }
  return [...units.values()];
}

/**
 * Casts a ballot, and refuses a confirmation that is not for what was asked. It throws
 * with the success status, which counts as an unknown outcome: the ballot may be in.
 */
export async function castConfirmedBallot(
  motionId: string,
  unitId: string,
  choice: BallotChoice,
): Promise<BallotConfirmation> {
  const answer = ballotConfirmationSchema.safeParse(
    await api.castBallot(motionId, { unitId, choice }),
  );
  const matches =
    answer.success &&
    answer.data.motionId.toLowerCase() === motionId.toLowerCase() &&
    answer.data.unitId.toLowerCase() === unitId.toLowerCase() &&
    answer.data.choice === choice;

  if (!matches) throw new ApiClientError(200, browserT().errors.unreadableResponse);
  return answer.data;
}

/**
 * Withdraws a ballot. Only the BFF's empty 204 confirms it: `request` answers anything
 * else with its body, so any body at all means the answer was not the acknowledgement,
 * and it throws with a success status, which counts as an unknown outcome.
 */
export async function withdrawConfirmedBallot(motionId: string, unitId: string): Promise<void> {
  const answer = await api.withdrawBallot(motionId, unitId);
  if (answer !== undefined) throw new ApiClientError(200, browserT().errors.unreadableResponse);
}

const FAILURE_BY_STATUS: Record<number, BallotFailure> = {
  400: "invalid",
  401: "signIn",
  403: "noAccess",
  409: "notOpen",
  423: "locked",
  428: "passExpired",
  501: "notBuilt",
  503: "unavailable",
};

export type BallotFailureView = {
  failure: BallotFailure;
  message: string;
  /** Only when Core says the write did not happen and that sending it again is fine. */
  canResend: boolean;
  /** Whether the motion on screen may be out of date, so it has to be read again. */
  needsReadBack: boolean;
};

/**
 * What a failed write means for the voter.
 *
 * An unknown outcome gets its own sentence whatever the error says, on both hops, and
 * anything unexpected counts as one. The rest keep the BFF's words, and a 403 that is
 * not the BFF's keeps the firewall's.
 */
export function describeBallotFailure(
  error: unknown,
  operation: "cast" | "withdraw",
  t: Dictionary,
): BallotFailureView {
  if (!(error instanceof ApiClientError) || motionOutcomeUnknown(error)) {
    return {
      failure: "unknown",
      message:
        operation === "cast" ? t.ballots.failure.unknown : t.ballots.failure.unknownWithdraw,
      canResend: false,
      needsReadBack: true,
    };
  }

  const failure = FAILURE_BY_STATUS[error.status] ?? "invalid";
  return {
    failure,
    message: error.message,
    canResend: failure === "locked",
    needsReadBack: failure === "notOpen",
  };
}

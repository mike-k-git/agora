import { decodeJwt } from "jose";
import { VMS_USER_TOKEN_LEEWAY_SECONDS, VmsUserTokenDeadlineReachedError, type VmsUserTokenSigner } from "./vms-user-token";
import { parseBallotAction, type VmsBallotClient, type VmsBallotResult } from "./vms-ballot-client";

export interface BallotActorTarget { userId: string; motionId: string; unitId: string }
export type BallotActionResult = Exclude<VmsBallotResult, { kind: "fresh-token" }>
  | { kind: "refused"; errorCode: "access_refused" | "motion_unavailable" | "deadline_reached" };

export class BallotActionRefusedError extends Error {
  constructor(readonly errorCode: "access_refused" | "motion_unavailable" | "deadline_reached") {
    super("Ballot action refused"); this.name = "BallotActionRefusedError";
  }
}

interface Options {
  client: VmsBallotClient;
  signer: VmsUserTokenSigner;
  // Mandatory trusted seam: active account + explicit frozen-authorized unit +
  // accepted confirmed OPEN + no stop intent + fresh DB-clock deadline checks.
  // Resolve only after releasing all transactions/locks. No panel flag or mere
  // administrator standing may substitute for frozen-unit authorization.
  authorize(target: Readonly<BallotActorTarget>): Promise<{ closesAt: Date }>;
  now?: () => Date;
}

// Inactive synchronous orchestration; no routes, jobs, persistence or logging.
// The only unattended resend is one fully rechecked invalid_token retry.
export function createBallotActionService({ client, signer, authorize, now = () => new Date() }: Options) {
  async function act(input: unknown): Promise<BallotActionResult> {
    const action = parseBallotAction(input);
    const target = Object.freeze({ userId: action.userId, motionId: action.motionId, unitId: action.unitId });
    let originalClose: number | undefined;
    async function check(): Promise<number> {
      const proof = await authorize(target);
      const close = proof.closesAt instanceof Date ? proof.closesAt.getTime() : NaN;
      if (!Number.isFinite(close) || (originalClose !== undefined && originalClose !== close)) throw new Error("Invalid ballot deadline");
      originalClose = close;
      checkClock(close);
      return close;
    }
    function checkClock(close: number): void {
      const value = now();
      if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error("Invalid ballot clock");
      // Preserve the existing signer's conservative fractional-second cutoff.
      if (value.getTime() >= Math.floor(close / 1_000) * 1_000) throw new BallotActionRefusedError("deadline_reached");
    }
    function failure(error: unknown): BallotActionResult {
      const reason: unknown = error instanceof BallotActionRefusedError ? Object.getOwnPropertyDescriptor(error, "errorCode")?.value : undefined;
      if (reason === "access_refused" || reason === "motion_unavailable" || reason === "deadline_reached") return { kind: "refused", errorCode: reason };
      if (error instanceof VmsUserTokenDeadlineReachedError) return { kind: "refused", errorCode: "deadline_reached" };
      return { kind: "operator", errorCode: "ballot_preflight_failure" };
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let token: string;
      try {
        const close = await check();
        token = await signer.issueForMotion({ userId: target.userId, closesAt: new Date(close) });
        const exp = decodeJwt(token).exp;
        if (typeof exp !== "number" || !Number.isSafeInteger(exp)
          || !Number.isSafeInteger((exp + VMS_USER_TOKEN_LEEWAY_SECONDS) * 1_000)) throw new Error("Invalid ballot capability");
        // Recheck after the await: a scheduling pause must not send an expired
        // short-lived capability even when the motion itself closes much later.
        checkClock(Math.min(close, (exp + VMS_USER_TOKEN_LEEWAY_SECONDS) * 1_000));
      } catch (error) { return failure(error); }
      let result: VmsBallotResult;
      try {
        result = action.operation === "cast"
          ? await client.cast({ motionId: target.motionId, unitId: target.unitId, choice: action.choice, token })
          : await client.withdraw({ motionId: target.motionId, unitId: target.unitId, token });
      } catch {
        // A client exception is not a known rejection, and never a replay signal.
        return { kind: "unknown", errorCode: "ballot_client_failure" };
      }
      if (result.kind === "fresh-token") {
        if (attempt === 0) continue;
        return { kind: "operator", errorCode: "invalid_token_retry_exhausted" };
      }
      if (result.kind === "operator" && result.errorCode === "http_403") {
        // Erasure can race the first authorization. Return a safe lost-access
        // refusal when explained; otherwise leave a terminal operator mismatch.
        // Close/cancellation can race this recheck but cannot explain VMS's
        // pre-lock authority refusal. Keep the original mismatch unless the
        // recheck establishes lost access specifically.
        try { await check(); } catch (error) {
          const recheck = failure(error);
          if (recheck.kind === "refused" && recheck.errorCode === "access_refused") return recheck;
        }
      }
      return result;
    }
    return { kind: "operator", errorCode: "invalid_token_retry_exhausted" };
  }
  return { act };
}

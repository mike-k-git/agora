import "server-only";

import { hasBallotPass, issueBallotPass } from "@/lib/api/ballot-pass";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { isSameOriginWrite } from "@/lib/api/same-origin";
import { isRouteMissing, readDetail, upstreamAuth, upstreamBase } from "@/lib/api/upstream";
import { getSession, touchSession } from "@/lib/auth/session";
import { toScopedViewer, type ScopedViewer } from "@/lib/auth/viewer";
import { getT } from "@/lib/i18n/server";
import * as store from "@/lib/mock/store";
import {
  BALLOT_FAILURE_STATUS,
  ballotCastBodySchema,
  ballotIdSchema,
  ballotWithdrawBodySchema,
  coreBallotFailure,
  toBallotConfirmation,
  type BallotCastBody,
  type BallotFailure,
  type CoreBallotAnswer,
} from "@/lib/schemas/ballot";

/**
 * The ballot routes of the BFF.
 *
 * Not `proxyJson`, for three reasons: it logs the path, which here holds the motion
 * and the unit; it turns a lost connection into a 503 that says to try again; and it
 * drops Core's `{outcome, errorCode}`.
 *
 * Each request reaches Core once. A delayed replay could overwrite a newer ballot
 * from a co-owner, so only the voter can send it again.
 */

const CAST_ROUTE = "POST /motions/:motionId/ballots";
const WITHDRAW_ROUTE = "DELETE /motions/:motionId/ballots/:unitId";
const PASS_ROUTE = "POST /api/motions/:motionId/ballots/pass";

/** One person's ballot: never stored by anything between here and the browser. */
export const PRIVATE = { "Cache-Control": "private, no-store", Vary: "Cookie" };

async function refuse(failure: BallotFailure, route: string): Promise<Response> {
  // The route's pattern only. Ids, the choice and the receipt stay out of the log.
  if (BALLOT_FAILURE_STATUS[failure] >= 500) console.error(`[ballot] ${route}: ${failure}`);

  const t = await getT();
  return Response.json(
    { detail: t.ballots.failure[failure] },
    { status: BALLOT_FAILURE_STATUS[failure], headers: PRIVATE },
  );
}

/**
 * Sends one request to Core and does not send it again. A lost connection gives
 * status 0. After a write, status 0 is an unknown outcome. Core may have saved the
 * write and lost only the reply. After a read, status 0 means that Core is unavailable.
 */
export async function askCore(
  path: string,
  viewer: ScopedViewer,
  init: RequestInit,
): Promise<CoreBallotAnswer> {
  const base = upstreamBase();
  // Not set up to reach Core, so nothing went out: the operator's problem, and a known one.
  if (!base) return { status: 503, body: { outcome: "operator", errorCode: "ballot_unavailable" } };

  const { accessToken } = await upstreamAuth(viewer);
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      // A redirect would send the request and the token to an address nobody configured.
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    return { status: 0, body: null };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // An empty or unreadable body stays null, and the checks below decide what it means.
  }
  return { status: response.status, body };
}

function failureOf(answer: CoreBallotAnswer): BallotFailure {
  return isRouteMissing(answer.status, readDetail(answer.body))
    ? "notBuilt"
    : coreBallotFailure(answer);
}

function ballotPath(motionId: string): string {
  return `/motions/${encodeURIComponent(motionId)}/ballots`;
}

/** Casts or changes a unit's ballot. The BFF's answer is built here, so `salt` ends here. */
export async function castBallot(
  viewer: ScopedViewer,
  motionId: string,
  body: BallotCastBody,
): Promise<Response> {
  const answer = mockDataEnabled()
    ? store.castCoreBallot(viewer, motionId, body)
    : await askCore(ballotPath(motionId), viewer, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

  if (answer.status !== 200 && answer.status !== 201) {
    // Any other 2xx is a success nobody agreed on, which `coreBallotFailure` calls unknown.
    return refuse(failureOf(answer), CAST_ROUTE);
  }

  const confirmation = toBallotConfirmation(answer.body, { motionId, ...body });
  return confirmation
    ? Response.json(confirmation, { status: 200, headers: PRIVATE })
    : refuse("unknown", CAST_ROUTE);
}

/** Withdraws a unit's ballot. Core takes no body and no JSON content type here. */
export async function withdrawBallot(
  viewer: ScopedViewer,
  motionId: string,
  unitId: string,
): Promise<Response> {
  const answer = mockDataEnabled()
    ? store.withdrawCoreBallot(viewer, motionId, unitId)
    : await askCore(`${ballotPath(motionId)}/${encodeURIComponent(unitId)}`, viewer, {
        method: "DELETE",
      });

  return answer.status === 204
    ? new Response(null, { status: 204, headers: PRIVATE })
    : refuse(failureOf(answer), WITHDRAW_ROUTE);
}

/**
 * What both routes do before and around the write: the origin, the session and the
 * ballot pass first, and from then on any throw counts as unknown, since the write may
 * have gone out. A missing or spent pass means nothing went to Core.
 */
async function guarded(
  request: Request,
  motionId: string,
  route: string,
  run: (viewer: ScopedViewer) => Promise<Response>,
): Promise<Response> {
  if (!isSameOriginWrite(request)) return refuse("forbidden", route);

  const identity = await getSession();
  if (!identity) return refuse("signIn", route);
  if (!(await hasBallotPass(identity.userId, motionId))) return refuse("passExpired", route);
  await touchSession();

  try {
    return await run(toScopedViewer(identity));
  } catch {
    return refuse("unknown", route);
  }
}

export function handleCast(request: Request, motionId: string): Promise<Response> {
  return guarded(request, motionId, CAST_ROUTE, async (viewer) => {
    const body = ballotCastBodySchema.safeParse(await request.json().catch(() => null));
    return ballotIdSchema.safeParse(motionId).success && body.success
      ? castBallot(viewer, motionId, body.data)
      : refuse("invalid", CAST_ROUTE);
  });
}

export function handleWithdraw(request: Request, motionId: string): Promise<Response> {
  return guarded(request, motionId, WITHDRAW_ROUTE, async (viewer) => {
    const body = ballotWithdrawBodySchema.safeParse(await request.json().catch(() => null));
    return ballotIdSchema.safeParse(motionId).success && body.success
      ? withdrawBallot(viewer, motionId, body.data.unitId)
      : refuse("invalid", WITHDRAW_ROUTE);
  });
}

/**
 * Opens, or renews, the ballot of one motion for ten minutes. Asked when the panel
 * appears and when the voter presses "Continue", never by a timer: a tab left alone
 * must run out. It counts as activity, so it also keeps the session alive.
 */
export async function handlePass(request: Request, motionId: string): Promise<Response> {
  if (!isSameOriginWrite(request)) return refuse("forbidden", PASS_ROUTE);
  if (!ballotIdSchema.safeParse(motionId).success) return refuse("invalid", PASS_ROUTE);

  const identity = await getSession();
  if (!identity) return refuse("signIn", PASS_ROUTE);
  await touchSession();

  // A duration, not a moment: the browser counts it on its own clock, which may be off.
  const expiresIn = await issueBallotPass(identity.userId, motionId);
  return Response.json({ expiresIn }, { headers: PRIVATE });
}

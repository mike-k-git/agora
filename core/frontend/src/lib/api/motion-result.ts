import "server-only";
import { toScopedViewer, type ScopedViewer } from "@/lib/auth/viewer";
import {
  coreResultFailure,
  coreResultSchema,
  receiptUnitsSchema,
  RESULT_FAILURE_STATUS,
  type ResultFailure,
} from "@/lib/schemas/motion-result";
import { askCore, PRIVATE } from "@/lib/api/ballots";
import { isRouteMissing, readDetail } from "@/lib/api/upstream";
import { getT } from "@/lib/i18n/server";
import { ballotIdSchema } from "@/lib/schemas/ballot";
import { getSession, touchSession } from "@/lib/auth/session";
import { z } from "zod";
import { parseEnvelope } from "@/lib/receipt/verify";

const RESULT_ROUTE = "GET /motions/:motionId/result";
const UNITS_ROUTE = "GET /motions/:motionId/receipt-units";
const RECEIPT_ROUTE = "GET /motions/:motionId/receipt/:unitId";

async function readCore(
  viewer: ScopedViewer,
  path: string,
  unavailable: "resultUnavailable" | "receiptUnavailable",
): Promise<{ status: number; body: unknown } | ResultFailure> {
  const answer = await askCore(path, viewer, { method: "GET" });
  if (answer.status === 200) return answer;
  const failure = coreResultFailure(answer);
  if (failure) return failure;
  if (isRouteMissing(answer.status, readDetail(answer.body))) return "notBuilt";
  return unavailable;
}

export async function readResult(viewer: ScopedViewer, motionId: string) {
  const answer = await readCore(
    viewer,
    `/motions/${encodeURIComponent(motionId)}/result`,
    "resultUnavailable",
  );
  if (typeof answer === "string") return answer;
  const parsed = coreResultSchema.safeParse(answer.body);
  if (!parsed.success) return "resultUnavailable";
  return parsed.data;
}

async function refuse(failure: ResultFailure, route: string): Promise<Response> {
  // The route's pattern only. Ids, the choice and the receipt stay out of the log.
  if (RESULT_FAILURE_STATUS[failure] >= 500) console.error(`[result] ${route}: ${failure}`);
  const t = await getT();
  return Response.json(
    { detail: t.results.failure[failure] },
    { status: RESULT_FAILURE_STATUS[failure], headers: PRIVATE },
  );
}

export async function resultResponse(viewer: ScopedViewer, motionId: string): Promise<Response> {
  const value = await readResult(viewer, motionId);
  if (typeof value === "string") return refuse(value, RESULT_ROUTE);
  return Response.json(value, { status: 200, headers: PRIVATE });
}

async function guarded(
  route: string,
  ids: string[],
  unavailable: "resultUnavailable" | "receiptUnavailable",
  run: (viewer: ScopedViewer) => Promise<Response>,
): Promise<Response> {
  if (!z.array(ballotIdSchema).safeParse(ids).success) return refuse("invalid", route);
  const identity = await getSession();
  if (identity === null) return refuse("signIn", route);
  await touchSession();
  try {
    return await run(toScopedViewer(identity));
  } catch {
    return refuse(unavailable, route);
  }
}

export async function handleResult(motionId: string): Promise<Response> {
  return guarded(RESULT_ROUTE, [motionId], "resultUnavailable", (v) => resultResponse(v, motionId));
}

export async function readReceiptUnits(viewer: ScopedViewer, motionId: string) {
  const answer = await readCore(
    viewer,
    `/motions/${encodeURIComponent(motionId)}/receipt-units`,
    "resultUnavailable",
  );
  if (typeof answer === "string") return answer;
  const parsed = receiptUnitsSchema.safeParse(answer.body);
  if (!parsed.success) return "resultUnavailable";
  return parsed.data;
}

export async function receiptUnitsResponse(
  viewer: ScopedViewer,
  motionId: string,
): Promise<Response> {
  const value = await readReceiptUnits(viewer, motionId);
  if (typeof value === "string") return refuse(value, UNITS_ROUTE);
  return Response.json(value, { status: 200, headers: PRIVATE });
}

export async function handleReceiptUnits(motionId: string): Promise<Response> {
  return guarded(UNITS_ROUTE, [motionId], "resultUnavailable", (v) =>
    receiptUnitsResponse(v, motionId),
  );
}

export async function readReceipt(viewer: ScopedViewer, motionId: string, unitId: string) {
  const answer = await readCore(
    viewer,
    `/motions/${encodeURIComponent(motionId)}/receipt/${encodeURIComponent(unitId)}`,
    "receiptUnavailable",
  );
  if (typeof answer === "string") return answer;
  if (parseEnvelope(JSON.stringify(answer.body)) === "malformed") return "receiptUnavailable";
  return answer;
}

export async function receiptResponse(viewer: ScopedViewer, motionId: string, unitId: string) {
  const value = await readReceipt(viewer, motionId, unitId);
  if (typeof value === "string") return refuse(value, RECEIPT_ROUTE);
  return Response.json(value.body, { status: 200, headers: PRIVATE });
}

export async function handleReceipt(motionId: string, unitId: string) {
  return guarded(RECEIPT_ROUTE, [motionId, unitId], "receiptUnavailable", (v) =>
    receiptResponse(v, motionId, unitId),
  );
}

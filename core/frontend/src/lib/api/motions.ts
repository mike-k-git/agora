import "server-only";

import { z, ZodError } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import {
  proxyJson,
  upstreamAuth,
  UpstreamUnreachableError,
} from "@/lib/api/upstream";
import { membershipFor } from "@/lib/auth/viewer";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { en as t } from "@/lib/i18n/en";
import * as store from "@/lib/mock/store";
import { ApiError } from "@/lib/mock/store";
import {
  coreMotionCreateBodySchema,
  coreMotionPageSchema,
  coreMotionPatchBodySchema,
  coreMotionSchema,
  motionScopeSchema,
  toMotionPageView,
  toMotionView,
  type MotionPageView,
  type MotionView,
} from "@/lib/schemas/motion-draft";

/**
 * Every motion operation of the BFF.
 *
 * Each one asks Core, or the demo store when `USE_MOCK_DATA` is on, and either
 * answer goes through the same schema and mapper. So the demo can never show a
 * field Core does not send, and the route handlers stay thin.
 */

/** The query of the motion list. The cursor is Core's: passed on, never read. */
export const motionListQuerySchema = z
  .object({
    organizationId: z.string().min(1),
    scope: motionScopeSchema,
    cursor: z.string().min(1).max(1024).optional(),
  })
  .strict();

function motionPath(motionId: string): string {
  return `/motions/${encodeURIComponent(motionId)}`;
}

function orgNameOf(viewer: ScopedViewer, orgId: string): string | null {
  return viewer.memberships.find((m) => m.orgId === orgId)?.orgName ?? null;
}

function toView(viewer: ScopedViewer, body: unknown): MotionView {
  const motion = coreMotionSchema.parse(body);
  return toMotionView(motion, orgNameOf(viewer, motion.organizationId));
}

/**
 * Runs one write, and says plainly when its outcome is not known.
 *
 * A write may have committed when no answer arrives, when Core answers 5xx, or
 * when its success cannot be read. Core's own 503 is the exception: it is a
 * refusal that is safe to retry. The screen tells the two apart by status, so
 * it can read the motion back instead of sending the write again. This never
 * retries: a replay could overwrite a colleague's newer save.
 */
async function write<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const unknown =
      error instanceof UpstreamUnreachableError ||
      error instanceof ZodError ||
      (error instanceof ApiError &&
        error.status >= 500 &&
        error.status !== 501 &&
        error.status !== 503);

    if (unknown) throw new ApiError(504, t.motions.outcomeUnknown);
    throw error;
  }
}

/**
 * One motion. A page render passes its own `auth`, read without a refresh; a Route
 * Handler leaves it out and gets a token refreshed when due.
 */
export async function readMotion(
  viewer: ScopedViewer,
  motionId: string,
  auth?: { accessToken?: string },
): Promise<MotionView> {
  if (mockDataEnabled()) return toView(viewer, store.readCoreMotion(viewer, motionId));

  return toView(
    viewer,
    await proxyJson<unknown>(motionPath(motionId), auth ?? (await upstreamAuth(viewer))),
  );
}

/** One page of one building. Core has no list across buildings, and neither does this. */
export async function listMotionPage(
  viewer: ScopedViewer,
  query: z.infer<typeof motionListQuerySchema>,
): Promise<MotionPageView> {
  const { orgId, orgName } = requireBuilding(viewer, query.organizationId);

  const body = mockDataEnabled()
    ? store.listCoreMotions(viewer, orgId, query.scope, query.cursor)
    : await proxyJson<unknown>(
        `/motions?${new URLSearchParams({
          organizationId: orgId,
          scope: query.scope,
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        })}`,
        await upstreamAuth(viewer),
      );

  return toMotionPageView(coreMotionPageSchema.parse(body), orgName);
}

function requireBuilding(viewer: ScopedViewer, orgId: string) {
  const membership = viewer.memberships.find((m) => m.orgId === orgId);
  if (!membership) throw new ApiError(404, t.motions.notFound);
  return { orgId: membership.orgId, orgName: membership.orgName };
}

/**
 * Creates a draft. The building named in the body has to be one this session
 * administers: `membershipFor` turns the request into a checked membership.
 */
export async function createMotionDraft(
  viewer: ScopedViewer,
  input: unknown,
): Promise<MotionView> {
  const body = parseBody(coreMotionCreateBodySchema, input);
  membershipFor(viewer, body.organizationId, "motion:create");

  return write(async () =>
    toView(
      viewer,
      mockDataEnabled()
        ? store.createCoreMotionDraft(viewer, body)
        : await proxyJson<unknown>("/motions", {
            ...(await upstreamAuth(viewer)),
            method: "POST",
            body: JSON.stringify(body),
          }),
    ),
  );
}

export async function saveMotionDraft(
  viewer: ScopedViewer,
  motionId: string,
  input: unknown,
): Promise<MotionView> {
  const body = parseBody(coreMotionPatchBodySchema, input);

  return write(async () =>
    toView(
      viewer,
      mockDataEnabled()
        ? store.patchCoreMotionDraft(viewer, motionId, body)
        : await proxyJson<unknown>(motionPath(motionId), {
            ...(await upstreamAuth(viewer)),
            method: "PATCH",
            body: JSON.stringify(body),
          }),
    ),
  );
}

/** Publishes a saved draft. Core takes exactly `{}`, and a replay answers the same 200. */
export async function publishMotion(
  viewer: ScopedViewer,
  motionId: string,
): Promise<MotionView> {
  return write(async () =>
    toView(
      viewer,
      mockDataEnabled()
        ? store.publishCoreMotion(viewer, motionId)
        : await proxyJson<unknown>(`${motionPath(motionId)}/publish`, {
            ...(await upstreamAuth(viewer)),
            method: "POST",
            body: JSON.stringify({}),
          }),
    ),
  );
}

function parseBody<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(400, t.motions.invalidRequest);
  return result.data;
}

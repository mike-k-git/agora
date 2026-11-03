import { mockDataEnabled } from "@/lib/api/data-mode";
import { noStore, withScope } from "@/lib/api/handler";
import { saveMotionDraft } from "@/lib/api/motions";
import type { MotionDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { getMotion } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getMotion(viewer, motionId);

    // A motion in another building must come back as 404, not 403 — the
    // backend has to agree, or this leaks which ids exist.
    return proxyJson<MotionDetail>(
      `/motions/${encodeURIComponent(motionId)}`,
      await upstreamAuth(viewer),
    );
  });
}

/** Saves part of a draft. The body is checked against Core's contract, not trusted. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  const body: unknown = await request.json().catch(() => null);

  return noStore(await withScope((viewer) => saveMotionDraft(viewer, motionId, body)));
}

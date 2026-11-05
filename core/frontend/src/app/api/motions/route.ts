import { MOTION_CURSOR_HEADER } from "@/lib/api/client";
import { noStore, withScope } from "@/lib/api/handler";
import {
  createMotionDraft,
  listMotionPage,
  motionListQuerySchema,
} from "@/lib/api/motions";
import { ApiError } from "@/lib/mock/store";
import { getT } from "@/lib/i18n/server";

/** One page of one building's motions. Core has no list across buildings. */
export async function GET(request: Request) {
  const t = await getT();
  const cursor = request.headers.get(MOTION_CURSOR_HEADER);
  const query = {
    ...Object.fromEntries(new URL(request.url).searchParams),
    ...(cursor === null ? {} : { cursor }),
  };

  return noStore(
    await withScope((viewer) => {
      const parsed = motionListQuerySchema.safeParse(query);
      if (!parsed.success) throw new ApiError(400, t.motions.invalidRequest);
      return listMotionPage(viewer, parsed.data);
    }),
  );
}

/** Creates a draft and nothing else: publishing is a separate request. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);

  return noStore(await withScope((viewer) => createMotionDraft(viewer, body)));
}

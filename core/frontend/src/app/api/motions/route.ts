import { noStore, withScope } from "@/lib/api/handler";
import {
  createMotionDraft,
  listMotionPage,
  motionListQuerySchema,
} from "@/lib/api/motions";
import { ApiError } from "@/lib/mock/store";
import { t } from "@/lib/i18n";

/** One page of one building's motions. Core has no list across buildings. */
export async function GET(request: Request) {
  const query = Object.fromEntries(new URL(request.url).searchParams);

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

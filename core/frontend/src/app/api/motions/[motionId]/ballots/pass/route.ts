import { handlePass } from "@/lib/api/ballots";

/** Opens or renews the ballot of one motion for ten minutes. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return handlePass(request, motionId);
}

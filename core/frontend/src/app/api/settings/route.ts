import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import { getSettings, updateProfile } from "@/lib/mock/store";

const updateProfileSchema = z.object({
  name: z.string().min(2).max(80),
});

export async function GET() {
  return withSession((viewer) => getSettings(viewer));
}

export async function PATCH(request: Request) {
  return withSession(async (viewer) => {
    const { name } = await parseBody(request, updateProfileSchema);
    return updateProfile(viewer, name);
  });
}

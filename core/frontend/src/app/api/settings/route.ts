import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withSession } from "@/lib/api/handler";
import type { AccountSettings } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { getSettings, updateProfile } from "@/lib/mock/store";

const updateProfileSchema = z.object({
  name: z.string().min(2).max(80),
});

export async function GET() {
  return withSession(async (viewer) => {
    if (mockDataEnabled()) return getSettings(viewer);

    return proxyJson<AccountSettings>("/settings", await upstreamAuth(viewer));
  });
}

export async function PATCH(request: Request) {
  return withSession(async (viewer) => {
    // Parsed before the branch, so a body the schema rejects is a 400 in both
    // modes. A request that is invalid against the store and merely unimplemented
    // against the backend would be two different bugs wearing one symptom.
    const { name } = await parseBody(request, updateProfileSchema);
    if (mockDataEnabled()) return updateProfile(viewer, name);

    return proxyJson<AccountSettings>("/settings", {
      ...(await upstreamAuth(viewer)),
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
  });
}

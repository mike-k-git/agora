import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { AccountSettings } from "@/lib/api/types";
import { ApiError, getSettings, updateProfile } from "@/lib/mock/store";

const updateProfileSchema = z.object({
  name: z.string().min(2).max(80),
});

/**
 * The account, and what it may do where.
 *
 * Against Core this makes no request. `GET /auth/me` answered all of it at
 * sign-in and the answer is in the session — proxying to a `/settings` endpoint
 * that does not exist only turned a page we can already render into a 404.
 *
 * What Core genuinely does not know is reported as unknown rather than guessed:
 * `oauth_provider` and `totp_secret` are stored and never served.
 */
export async function GET() {
  // `withScope` rather than `withSession`: the page is about the account across
  // every building, not about the one currently selected.
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getSettings(viewer);

    return {
      name: viewer.name,
      email: viewer.email,
      authProvider: null,
      twoFactorEnabled: null,
      canEditProfile: false,
      access: viewer.memberships,
    } satisfies AccountSettings;
  });
}

export async function PATCH(request: Request) {
  return withScope(async (viewer) => {
    // Parsed before the branch, so a body the schema rejects is a 400 in both
    // modes. A request that is invalid against the store and merely unimplemented
    // against the backend would be two different bugs wearing one symptom.
    const { name } = await parseBody(request, updateProfileSchema);
    if (mockDataEnabled()) return updateProfile(viewer, name);

    // Core has no write path for a profile: `/auth` offers register, login,
    // refresh, logout, erasure and `me`, and none of them takes a name. The
    // page does not render the form against Core, so reaching here means a
    // client that was not told — which is worth an explicit refusal.
    throw new ApiError(
      501,
      "Core cannot change an account's profile — no endpoint accepts one.",
    );
  });
}

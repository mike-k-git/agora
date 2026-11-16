import "server-only";

import { mockDataEnabled } from "@/lib/api/data-mode";
import type { AccountSettings } from "@/lib/api/types";
import { upstreamAuth } from "@/lib/api/upstream";
import { coreReadProfile, coreUpdateProfile } from "@/lib/auth/core-client";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { en as t } from "@/lib/i18n/en";
import * as store from "@/lib/mock/store";
import { ApiError } from "@/lib/mock/store";
import { profilePatchSchema, type ProfileNames } from "@/lib/schemas/settings";

/**
 * The settings page's account. Who the viewer is and what they may do comes from the
 * session, so the page renders whether or not Core answers. Only the name parts need a
 * read, and `authProvider` and `twoFactorEnabled` stay unknown: Core serves neither.
 */
function toSettings(
  viewer: ScopedViewer,
  name: string | null,
  names: ProfileNames,
  canEditProfile: boolean,
): AccountSettings {
  return {
    name,
    ...names,
    email: viewer.email,
    authProvider: null,
    twoFactorEnabled: null,
    canEditProfile,
    access: viewer.memberships,
  };
}

export async function readSettings(viewer: ScopedViewer): Promise<AccountSettings> {
  if (mockDataEnabled()) return store.getSettings(viewer);

  const { accessToken } = await upstreamAuth(viewer);
  try {
    const profile = await coreReadProfile(accessToken);
    return toSettings(viewer, profile.name, profile, true);
  } catch (error) {
    // A dead session says so. Otherwise the page still shows the rest, and the form
    // stays off: without the saved parts, a patch could not say what changed.
    if (error instanceof ApiError && error.status === 401) throw error;
    return toSettings(viewer, viewer.name, { firstName: null, lastName: null }, false);
  }
}

export async function saveProfile(
  viewer: ScopedViewer,
  input: unknown,
): Promise<AccountSettings> {
  const patch = profilePatchSchema.safeParse(input);
  if (!patch.success) throw new ApiError(400, t.settings.nameInvalid);

  if (mockDataEnabled()) return store.updateProfile(viewer, patch.data);

  const { accessToken } = await upstreamAuth(viewer);
  const profile = await coreUpdateProfile(accessToken, patch.data);
  return toSettings(viewer, profile.name, profile, true);
}

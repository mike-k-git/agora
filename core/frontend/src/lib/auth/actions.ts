"use server";

import { ApiError, authenticate, switchOrganization } from "@/lib/mock/store";
import { loginSchema, type LoginInput } from "@/lib/auth/schemas";
import {
  clearSessionCookie,
  getSession,
  setSessionCookie,
  signSession,
} from "@/lib/auth/session";

export type ActionResult = { ok: true } | { ok: false; message: string };

export async function login(input: LoginInput): Promise<ActionResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Enter a valid email address and password." };
  }

  const identity = authenticate(parsed.data.email, parsed.data.password);
  if (!identity) {
    return { ok: false, message: "Email or password is incorrect." };
  }

  await setSessionCookie(await signSession(identity));
  return { ok: true };
}

export async function logout(): Promise<ActionResult> {
  await clearSessionCookie();
  return { ok: true };
}

/**
 * Makes a different building the active one by re-issuing the session cookie.
 * The active building lives in the session rather than the URL, so every page
 * is scoped by it without carrying an org id around.
 *
 * Membership is re-checked server-side — the switcher is a client control and
 * cannot be trusted to only offer buildings the account belongs to.
 */
export async function setActiveOrganization(orgId: string): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: "Your session has expired." };

  try {
    const next = switchOrganization(session, orgId);
    await setSessionCookie(await signSession(next));
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, message: error.message };
    throw error;
  }
}

"use server";

import type { Panel } from "@/lib/api/types";
import { ApiError } from "@/lib/mock/store";
import { authProvider } from "@/lib/auth/provider";
import { loginSchema, type LoginInput } from "@/lib/auth/schemas";
import {
  clearSessionCookie,
  getSession,
  getUpstreamCredential,
  setSessionCookie,
  signSession,
} from "@/lib/auth/session";

export type ActionResult = { ok: true } | { ok: false; message: string };

export async function login(input: LoginInput): Promise<ActionResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Enter a valid email address and password." };
  }

  let result;
  try {
    result = await authProvider.login(parsed.data.email, parsed.data.password);
  } catch (error) {
    // The Core provider refuses through ApiError — a wrong password, an
    // unreachable backend, a missing bridge. All of them are things the person
    // in front of the form needs told, not swallowed.
    if (error instanceof ApiError) return { ok: false, message: error.message };
    throw error;
  }

  if (!result) {
    return { ok: false, message: "Email or password is incorrect." };
  }

  await setSessionCookie(await signSession(result.identity, result.upstream));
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
 * Only `activeOrgId` moves — the memberships themselves are rebuilt from the
 * store so that rights (including administrator rights, which are per
 * building) are re-read rather than carried over from the previous session.
 *
 * Membership is re-checked server-side — the switcher is a client control and
 * cannot be trusted to only offer buildings the account belongs to.
 */
export async function setActiveOrganization(orgId: string): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: "Your session has expired." };

  try {
    const next = await authProvider.setActiveOrganization(session, orgId);
    // Re-issuing the cookie must not drop the backend credential with it.
    await setSessionCookie(await signSession(next, await getUpstreamCredential()));
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, message: error.message };
    throw error;
  }
}

/**
 * Moves the session to the other panel by re-issuing the cookie.
 *
 * The panel sits in the session for the same reason the active building does:
 * putting it in the URL would mean every route, link and query key carrying it
 * for the sake of a control used a few times a day. It also means the server
 * knows which hat the viewer is wearing without being told by the request,
 * which is what makes the capability matrix enforceable.
 *
 * Callers must clear the query cache afterwards — the previous panel's data is
 * scoped to different rights and, often, to a different building.
 */
export async function setPanel(panel: Panel): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: "Your session has expired." };

  try {
    const next = await authProvider.setPanel(session, panel);
    await setSessionCookie(await signSession(next, await getUpstreamCredential()));
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, message: error.message };
    throw error;
  }
}

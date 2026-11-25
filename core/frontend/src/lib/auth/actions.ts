"use server";

import type { AuthIdentity, Panel } from "@/lib/api/types";
import { cookies } from "next/headers";

import { en } from "@/lib/i18n/en";
import { isLocale, LOCALE_COOKIE, type Locale } from "@/lib/i18n/locales";
import { translatedForRequest } from "@/lib/i18n/server";
import { ApiError } from "@/lib/mock/store";
import { coreLogout } from "@/lib/auth/core-client";
import { describeErasureFailure } from "@/lib/auth/account-erasure";
import { authProvider } from "@/lib/auth/provider";
import {
  claimInviteSchema,
  loginSchema,
  registerSchema,
  type ClaimInviteInput,
  type LoginInput,
  type RegisterInput,
} from "@/lib/auth/schemas";
import {
  clearSessionCookie,
  getSession,
  issueSession,
  peekRefreshToken,
  reissueSession,
} from "@/lib/auth/session";
import {
  accountErasureFormSchema,
  type AccountErasureFormValues,
} from "@/lib/schemas/account-erasure";
import {
  coreOrganizationRequestSchema,
  coreOwnOrganizationRequestsSchema,
  organizationRequestFormSchema,
  toCreateOrganizationRequestBody,
  toOrganizationRequestsView,
  toOrganizationStatusView,
  type OrganizationRequestFormValues,
  type OrganizationRequestsView,
  type OrganizationStatusView,
} from "@/lib/schemas/organization-request";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export type ActionResult = { ok: true } | { ok: false; message: string };

/**
 * Saves the language chosen in the switcher, or forgets it so the browser decides
 * again. A cookie stands in for the account field Core does not have yet.
 */
export async function setLanguage(locale: Locale | null): Promise<ActionResult> {
  const cookieStore = await cookies();
  if (locale === null) {
    cookieStore.delete(LOCALE_COOKIE);
    return { ok: true };
  }
  if (!isLocale(locale)) return refuse("Check the form and try again.");

  cookieStore.set(LOCALE_COOKIE, locale, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
  });
  return { ok: true };
}

/** A failed action, in the language of the person who ran it. */
async function refuse(message: string): Promise<{ ok: false; message: string }> {
  return { ok: false, message: await translatedForRequest(message) };
}

export async function login(input: LoginInput): Promise<ActionResult> {
  const parsed = loginSchema(en).safeParse(input);
  if (!parsed.success) {
    return refuse("Enter a valid email address and password.");
  }

  let result;
  try {
    result = await authProvider.login(parsed.data.email, parsed.data.password);
  } catch (error) {
    // The Core provider refuses through ApiError — a wrong password, an
    // unreachable backend, a missing bridge. All of them are things the person
    // in front of the form needs told, not swallowed.
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }

  if (!result) {
    return refuse("Email or password is incorrect.");
  }

  await issueSession(result.identity, result.upstream);
  return { ok: true };
}

/**
 * Creates an account and leaves the viewer signed out.
 *
 * That is the whole flow on purpose: a new account belongs to no building, and
 * an administrator has to place it in one before there is anything to see. The
 * form says so rather than dropping someone into an empty shell.
 */
export async function register(input: RegisterInput): Promise<ActionResult> {
  const parsed = registerSchema(en).safeParse(input);
  if (!parsed.success) {
    // The client already validated with the same schema, so reaching this means
    // the form was bypassed. One sentence is enough — field-level messages are
    // the form's job, and repeating them here would let a crafted request
    // enumerate the rules.
    return refuse("Check the form and try again.");
  }

  try {
    await authProvider.register(parsed.data.email, parsed.data.password);
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }

  return { ok: true };
}

/**
 * Ends the session here and, when there is one, upstream.
 *
 * Order matters: the refresh credential has to be read before the cookie is
 * cleared, and the cookie has to be cleared whether or not Core answers. A
 * viewer who cannot sign out because the backend is unreachable is worse off
 * than one whose refresh family outlives the click — so the upstream call is
 * best-effort and its failure is swallowed rather than shown.
 *
 * Without this, the refresh family stays valid for its full life after someone
 * believes they have signed out, which is the whole point of having revocation.
 */
export async function logout(): Promise<ActionResult> {
  const refreshToken = await peekRefreshToken();

  if (refreshToken) {
    try {
      await coreLogout(refreshToken);
    } catch {
      // Logged upstream already. Signing out locally still has to happen.
    }
  }

  await clearSessionCookie();
  return { ok: true };
}

/**
 * Erases the signed-in account, then ends the session here. Core has already
 * revoked the credentials, so there is nothing to sign out of upstream.
 *
 * A Server Action, not a Route Handler: the WAF leaves the password out of its
 * inspection and audit log only on a Server Action body. Nothing logs it here.
 */
export async function eraseAccount(input: AccountErasureFormValues): Promise<ActionResult> {
  const parsed = accountErasureFormSchema(en).safeParse(input);
  if (!parsed.success) return refuse("Enter your current password.");

  const session = await getSession();
  if (!session) return refuse("Your session has expired.");

  try {
    await authProvider.eraseAccount(session, parsed.data.password);
  } catch (error) {
    const message = describeErasureFailure(error);
    if (message !== null) return refuse(message);
    throw error;
  }

  await clearSessionCookie();
  return { ok: true };
}

/**
 * Accepts an invitation and re-issues the session with what it granted.
 *
 * The cookie has to be rewritten, not refreshed by a page load: the account was
 * carrying no memberships a moment ago, and `src/proxy.ts` routes on exactly
 * that. Until the new identity is signed into the cookie, the app still knows
 * the person as somebody with nowhere to go.
 */
export async function claimInvite(input: ClaimInviteInput): Promise<ActionResult> {
  const parsed = claimInviteSchema(en).safeParse(input);
  if (!parsed.success) {
    return refuse("That does not look like an invitation code.");
  }

  const session = await getSession();
  if (!session) return refuse("Your session has expired.");

  try {
    const next = await authProvider.claimInvite(session, parsed.data.token);
    await reissueSession(next);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }
}

/**
 * Asks for a new building. It changes nothing in the session: the account gains
 * a building only when a superuser approves it, and `refreshAccess` picks that
 * up.
 */
export async function requestOrganization(
  input: OrganizationRequestFormValues,
): Promise<
  { ok: true; request: OrganizationStatusView | null } | { ok: false; message: string }
> {
  const parsed = organizationRequestFormSchema(en).safeParse(input);
  if (!parsed.success) {
    return refuse("Check the building's name and address.");
  }

  const session = await getSession();
  if (!session) return refuse("Your session has expired.");

  try {
    const created = await authProvider.createOrganizationRequest(
      session,
      toCreateOrganizationRequestBody(parsed.data),
    );
    return {
      ok: true,
      request: toOrganizationStatusView(coreOrganizationRequestSchema.parse(created)),
    };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }
}

/** The account's own requests, for the welcome page. */
export async function listOrganizationRequests(): Promise<
  { ok: true; view: OrganizationRequestsView } | { ok: false; message: string }
> {
  const session = await getSession();
  if (!session) return refuse("Your session has expired.");

  try {
    const own = await authProvider.listOrganizationRequests(session);
    return {
      ok: true,
      view: toOrganizationRequestsView(
        own === null ? null : coreOwnOrganizationRequestsSchema.parse(own),
      ),
    };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }
}

/** Takes back a request that nobody has reviewed yet. */
export async function withdrawOrganizationRequest(
  requestId: string,
): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return refuse("Your session has expired.");

  try {
    await authProvider.withdrawOrganizationRequest(session, requestId);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }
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
  if (!session) return refuse("Your session has expired.");

  try {
    const next = await authProvider.setActiveOrganization(session, orgId);
    // Re-issuing the cookie must not drop the backend credential with it.
    await reissueSession(next);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }
}

/**
 * Moves the session to another unit of the building it is already in.
 *
 * A unit, like a building and a panel, is scope rather than navigation: it
 * decides what every per-unit screen answers about, so it lives in the session
 * instead of in the URL. Rejecting a unit the account does not hold is the
 * provider's job — this control is a client control.
 */
/**
 * Re-reads what the account may do, and re-issues the cookie with it.
 *
 * The session is a snapshot taken at sign-in. Somebody added to a unit while
 * signed in saw nothing until they signed out and back in, and reloading did
 * not help because the page is rendered from the cookie — so the fix has to
 * write a new one, which only an action or a route handler may do. A server
 * component cannot, which is why this is called from the client rather than
 * from the layout.
 *
 * Reports whether anything changed, so a caller can re-render only when there
 * is something new — and *why* it failed, so a caller that was asked for this
 * can say so. `scopeChanged` narrows it to what decides which building every
 * cached answer belongs to: a caller that throws its cache away does so only
 * then, and a new name alone keeps what is on the screen (#400).
 *
 * Both matter, and they are not the same caller. Run on its own — when the app
 * opens, when the tab is returned to — a failure is not worth interrupting
 * anybody over: the session they had a moment ago is the session they still
 * have. Run because somebody just renamed a building, silence is the bug: the
 * change was made upstream and the screen would go on showing the old name with
 * nothing to explain it.
 *
 * The usual reason is a refresh family that can no longer be spent — expired,
 * or revoked after a replay — which means the session cannot act at all and the
 * only cure is signing in again. That is worth being told once, by the screen
 * that noticed.
 */
export async function refreshAccess(): Promise<{
  ok: boolean;
  changed: boolean;
  scopeChanged: boolean;
  message?: string;
}> {
  const session = await getSession();
  if (!session) {
    return {
      ...(await refuse("Your session has expired.")),
      changed: false,
      scopeChanged: false,
    };
  }

  try {
    const next = await authProvider.refreshAccess(session);
    const changed = accessFingerprint(next) !== accessFingerprint(session);
    const scopeChanged = scopeFingerprint(next) !== scopeFingerprint(session);
    if (changed) await reissueSession(next);
    return { ok: true, changed, scopeChanged };
  } catch (error) {
    return {
      ...(await refuse(
        error instanceof ApiError ? error.message : "Could not re-read your access.",
      )),
      changed: false,
      scopeChanged: false,
    };
  }
}

/**
 * Everything about a session that a screen would render differently.
 *
 * Built field by field rather than by stringifying the identity, because that
 * compares key order too: two objects carrying identical access would differ
 * whenever one was rebuilt with its keys in another sequence, and every
 * refresh would then re-issue the cookie and re-render the app for nothing.
 *
 * Ordered, because the backend's order is what the switcher renders — a
 * building moving up the list is a visible change even when nothing was gained
 * or lost.
 */
function accessFingerprint(identity: AuthIdentity): string {
  return JSON.stringify([identity.name, scopeFingerprint(identity)]);
}

/**
 * The part of the fingerprint that decides what every cached answer is about:
 * the panel, the building and unit in use, and the memberships. The account's
 * name is not part of it, so renaming yourself is not a reason to forget data.
 */
function scopeFingerprint(identity: AuthIdentity): string {
  return JSON.stringify([
    identity.panel,
    identity.activeOrgId,
    identity.activeUnitId,
    identity.memberships.map((membership) => [
      membership.orgId,
      membership.orgName,
      membership.orgAddress,
      membership.isAdmin,
      membership.units.map((unit) => [unit.membershipId, unit.unitId, unit.unit, unit.unitRole]),
    ]),
  ]);
}

export async function setActiveUnit(unitId: string): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return refuse("Your session has expired.");

  try {
    const next = await authProvider.setActiveUnit(session, unitId);
    await reissueSession(next);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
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
  if (!session) return refuse("Your session has expired.");

  try {
    const next = await authProvider.setPanel(session, panel);
    await reissueSession(next);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.message);
    throw error;
  }
}

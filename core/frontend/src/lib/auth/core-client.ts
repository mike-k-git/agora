import "server-only";

import { z } from "zod";

import { proxyJson } from "@/lib/api/upstream";
import { ApiError } from "@/lib/mock/store";
import type { ProfilePatch } from "@/lib/schemas/settings";

/**
 * The Core backend's authentication endpoints, and nothing else.
 *
 * Kept apart from `src/lib/api/upstream.ts` because these routes are the only
 * ones called *without* a bearer token — they are how one is obtained, renewed
 * and discarded, and they carry whatever credential they need in the body.
 * Everything else goes through `proxyJson` with a token attached by
 * `upstreamAuth`. `isUnauthenticatedRoute` there lists the same set, and the
 * two must not drift: a route missing from it turns a wrong password into
 * "your session has expired".
 *
 * `GET /auth/me` is the exception that proves the rule — it needs the token it
 * was just handed. It lives here because it completes the login flow, and it is
 * called again whenever the viewer switches building or panel, since that is
 * where per-building rights are re-read.
 *
 * Responses are parsed rather than cast. The backend freezes its token claims
 * and error shape (see `core/backend/src/modules/auth/`), so a body that stops
 * matching means the contract moved, and failing here says so plainly instead
 * of producing an identity with `undefined` in it.
 */

/**
 * How long an access token lives, per `ACCESS_TOKEN_TTL_SECONDS` in
 * `core/backend/src/modules/auth/access-token.ts`.
 *
 * Read from the login response rather than trusted from here — this constant
 * only exists so the number is visible in one place. Nothing outside
 * `src/lib/auth/session.ts` sees it: the credential is rotated before it
 * expires, so a session outlives any single access token by design. How long a
 * session itself lasts is a separate question with two answers, both in
 * `src/lib/auth/secret.ts`.
 */
export const CORE_ACCESS_TOKEN_TTL_SECONDS = 900;

/**
 * What `POST /auth/login` and `POST /auth/refresh` both answer.
 *
 * The refresh credential is **rotated**: each one may be spent once, and Core
 * treats a second use of the same value as a replay and revokes the whole
 * family (`RefreshCredentialReplayError` in
 * `core/backend/src/modules/auth/service.ts`). Everything about how this app
 * stores and spends it follows from that — see `refreshUpstreamCredential` in
 * `src/lib/auth/session.ts`.
 *
 * `refreshExpiresAt` is the *family's* fixed expiry and does not move when a
 * credential is rotated, so it is the real ceiling on how long a session can be
 * kept alive without signing in again.
 */
const tokenBundleSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  tokenType: z.literal("Bearer"),
  expiresIn: z.number().int().positive(),
  refreshExpiresAt: z.string().min(1),
});

export type CoreTokenBundle = z.infer<typeof tokenBundleSchema>;

/**
 * What `POST /auth/register` answers, and it alone.
 *
 * Registration returns the account that was just created and nothing about
 * where it belongs, because it belongs nowhere yet. This stayed as it was when
 * `GET /auth/me` grew its organization access, so the two endpoints no longer
 * share a shape — and must no longer share a schema. Extending one schema to
 * cover both would have turned every successful registration into a `502`.
 */
const registeredUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
});

/**
 * One unit the caller holds in a building.
 *
 * `unitId` is nullable alongside a non-null role: the wire shape allows a
 * membership that names a role but no unit. Such a membership is not a ballot —
 * there is nothing to sign one with — and the model downstream branches on it
 * rather than skipping it silently.
 *
 * Every constraint is copied from `currentUserMembershipResponseSchema` in
 * `core/backend/src/modules/auth/routes.ts` verbatim. A stricter one here would
 * reject a legal response as a broken contract.
 */
const coreUnitMembershipSchema = z.object({
  membershipId: z.uuid(),
  unitRole: z.enum(["OWNER", "TENANT"]),
  unit: z.string().max(255).nullable(),
  unitId: z.uuid().nullable(),
});

/**
 * One building the caller has access to, with every unit they hold in it.
 *
 * The nesting is the point. An earlier revision of the backend served one flat
 * row per building and lost data for anyone owning one unit and renting
 * another in the same building; grouping was the fix. Nothing on this side may
 * collapse it back.
 *
 * `isAdmin` is an organization-level relation and is independent of units: an
 * administrator who lives elsewhere arrives with `memberships: []`.
 *
 * `organizationName` is nullable because the column is. No API write path can
 * produce it today, but a name is used for sorting and a missing one must not
 * throw.
 */
const coreOrganizationSchema = z.object({
  organizationId: z.uuid(),
  organizationName: z.string().max(255).nullable(),
  organizationAddress: z.string().max(255).nullable(),
  isAdmin: z.boolean(),
  memberships: z.array(coreUnitMembershipSchema),
});

/**
 * What `GET /auth/me` answers: the account, and its complete access.
 *
 * Ordering is the backend's: organizations by name then id, memberships by
 * unit, unit id, then membership id. It is deterministic upstream, so nothing
 * here re-sorts — a second sort with a different collation would only make the
 * two disagree.
 */
const currentUserSchema = z.object({
  id: z.uuid(),
  // Core allows 511 code points, so an emoji counts as one, not as two.
  name: z
    .string()
    .refine((value) => Array.from(value).length <= 511)
    .nullable(),
  email: z.email(),
  organizations: z.array(coreOrganizationSchema),
});

/** The same answer with the stored name parts, for the one screen that edits them. */
const coreProfileSchema = currentUserSchema.extend({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
});

export type CoreCredential = CoreTokenBundle;
export type CoreRegisteredUser = z.infer<typeof registeredUserSchema>;
export type CoreCurrentUser = z.infer<typeof currentUserSchema>;
export type CoreOrganizationAccess = z.infer<typeof coreOrganizationSchema>;
export type CoreUnitMembership = z.infer<typeof coreUnitMembershipSchema>;

function parse<T>(schema: z.ZodType<T>, body: unknown, route: string): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(
      502,
      `The backend's ${route} response did not match the expected shape.`,
    );
  }
  return result.data;
}

/**
 * Exchanges credentials for an access token.
 *
 * Throws `ApiError(401)` for a wrong email or password — the backend answers
 * unknown accounts, wrong passwords and OAuth-only accounts identically, so
 * there is nothing here to distinguish and nothing that should be.
 */
export async function coreLogin(
  email: string,
  password: string,
): Promise<CoreCredential> {
  const body = await proxyJson<unknown>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });

  return parse(tokenBundleSchema, body, "POST /auth/login");
}

/**
 * Spends one refresh credential and returns its successor.
 *
 * Every failure mode here ends the session rather than retrying: a `401` means
 * the credential was already spent, expired, or belongs to a family Core
 * revoked, and none of those get better by asking again. The caller signs the
 * viewer out.
 */
export async function coreRefresh(refreshToken: string): Promise<CoreTokenBundle> {
  const body = await proxyJson<unknown>("/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken }),
  });

  return parse(tokenBundleSchema, body, "POST /auth/refresh");
}

/**
 * Revokes the refresh family this credential belongs to.
 *
 * Idempotent upstream, and deliberately best-effort here: signing out must
 * clear the local cookie whether or not Core is reachable. A viewer who cannot
 * sign out because the backend is down is worse off than one whose refresh
 * family outlives the click by a few minutes.
 */
export async function coreLogout(refreshToken: string): Promise<void> {
  await proxyJson<unknown>("/auth/logout", {
    method: "POST",
    body: JSON.stringify({ refreshToken }),
  });
}

/**
 * Who the token belongs to, and every building they may act in.
 *
 * This is the read the whole session rests on: it is what turns an
 * authenticated token into an identity that can reach the app rather than only
 * the welcome page. It is also re-read on every organization and panel switch,
 * because rights are granted per building and may have been withdrawn between
 * two clicks.
 *
 * An empty `organizations` array is a valid answer, not a failure — a new
 * account belongs to nothing until an administrator adds it to a unit.
 */
export async function coreMe(accessToken: string): Promise<CoreCurrentUser> {
  const body = await proxyJson<unknown>("/auth/me", { accessToken });

  return parse(currentUserSchema, body, "GET /auth/me");
}

/** The account with its stored name parts. An absent token comes back as a 401. */
export async function coreReadProfile(accessToken: string | undefined) {
  const body = await proxyJson<unknown>("/auth/me", { accessToken });
  return parse(coreProfileSchema, body, "GET /auth/me");
}

/** Saves the parts in `patch`. Core answers with the account as it now stands. */
export async function coreUpdateProfile(accessToken: string | undefined, patch: ProfilePatch) {
  const body = await proxyJson<unknown>("/auth/me", {
    accessToken,
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return parse(coreProfileSchema, body, "PATCH /auth/me");
}

/**
 * Accepts an invitation, which is how an account gains its first building.
 *
 * Not an `/auth` route, and here anyway: it changes what the session *is*,
 * which is what this file is for. Everything else about a building goes through
 * `src/lib/api/core-units.ts`, but nothing there can alter the identity.
 *
 * The response is the membership that was created. It is discarded — the caller
 * re-reads `GET /auth/me` rather than patching one row into the session, since
 * the same claim may also be the moment a whole building appears.
 */
export async function coreClaimInvite(
  accessToken: string,
  token: string,
): Promise<void> {
  await proxyJson<unknown>("/invites/claim", {
    accessToken,
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

/**
 * Asks for a new building. Answers the stored request, unparsed here because
 * the mapper is shared with the demo store.
 */
export async function coreCreateOrganizationRequest(
  accessToken: string | undefined,
  body: { name: string; address: string | null },
): Promise<unknown> {
  return proxyJson<unknown>("/organizations/requests", {
    accessToken,
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Reads the signed-in requester’s own organization requests. */
export async function coreListOwnOrganizationRequests(
  accessToken: string | undefined,
): Promise<unknown> {
  return proxyJson<unknown>("/organizations/requests/mine", { accessToken });
}

/** Withdraws one pending request owned by the signed-in requester. */
export async function coreWithdrawOrganizationRequest(
  accessToken: string | undefined,
  requestId: string,
): Promise<void> {
  await proxyJson<unknown>(
    `/organizations/requests/${encodeURIComponent(requestId)}`,
    { accessToken, method: "DELETE" },
  );
}

/**
 * Erases the account behind this token. Empty 204 on success. The password goes
 * in the body and nowhere else: `proxyJson` never logs one.
 */
export async function coreEraseAccount(
  accessToken: string | undefined,
  password: string,
): Promise<void> {
  const answer = await proxyJson<unknown>("/auth/account-erasure", {
    accessToken,
    method: "POST",
    body: JSON.stringify({ password }),
  });
  // `proxyJson` answers undefined for a 204 and nothing else. Only that confirms the
  // erasure: any other success is not Core's acknowledgement, so the session stays.
  if (answer !== undefined) throw new ApiError(502, "Core did not confirm the erasure.");
}

/**
 * Only the keys this app relies on. The rest of Core's file passes through
 * untouched: it is the resident's data, and checking it field by field here
 * would drop whatever Core adds later.
 */
const accountExportSchema = z.looseObject({
  schema_version: z.literal(1),
  exported_at: z.string(),
  profile: z.looseObject({ email: z.string() }),
});

/**
 * The signed-in account's data, as Core exports it (`POST /auth/account-export`,
 * `core/backend/docs/account-export.md`). The subject is the token's: the request
 * has no body, and Core refuses a selector anyway.
 *
 * Returned as the file's text. Core writes it with two-space indentation and a
 * final newline, and this writes it the same way, so the resident gets the file
 * Core prepared. Nothing from it reaches a log.
 */
export async function coreExportAccount(accessToken: string | undefined): Promise<string> {
  const body = await proxyJson<unknown>("/auth/account-export", {
    accessToken,
    method: "POST",
  });
  // Checked, then written from Core's own object: the parsed copy lists the
  // checked keys first, and the file would no longer read as Core ordered it.
  parse(accountExportSchema, body, "POST /auth/account-export");
  return `${JSON.stringify(body, null, 2)}\n`;
}

/**
 * Creates an account. It has no memberships and no session afterwards, so the
 * viewer still cannot enter any building — see `docs/BACKEND-CONTRACT.md`.
 */
export async function coreRegister(
  email: string,
  password: string,
): Promise<CoreRegisteredUser> {
  const body = await proxyJson<unknown>("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });

  return parse(registeredUserSchema, body, "POST /auth/register");
}

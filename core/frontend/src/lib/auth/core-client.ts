import "server-only";

import { z } from "zod";

import { proxyJson } from "@/lib/api/upstream";
import { ApiError } from "@/lib/mock/store";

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
 * was just handed, and lives here only because it completes the login flow.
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

const userResponseSchema = z.object({
  id: z.uuid(),
  email: z.email(),
});

export type CoreCredential = CoreTokenBundle;
export type CoreUser = z.infer<typeof userResponseSchema>;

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

/** Who the token belongs to. Today: an id and an email, and nothing more. */
export async function coreMe(accessToken: string): Promise<CoreUser> {
  const body = await proxyJson<unknown>("/auth/me", { accessToken });

  return parse(userResponseSchema, body, "GET /auth/me");
}

/**
 * Creates an account. It has no memberships and no session afterwards, so the
 * viewer still cannot enter any building — see `docs/BACKEND-CONTRACT.md`.
 */
export async function coreRegister(
  email: string,
  password: string,
): Promise<CoreUser> {
  const body = await proxyJson<unknown>("/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });

  return parse(userResponseSchema, body, "POST /auth/register");
}

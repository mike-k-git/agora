import "server-only";

import { z } from "zod";

import { proxyJson } from "@/lib/api/upstream";
import { ApiError } from "@/lib/mock/store";

/**
 * The Core backend's authentication endpoints, and nothing else.
 *
 * Kept apart from `src/lib/api/upstream.ts` because these three routes are the
 * only ones that are called *without* a credential — they are how one is
 * obtained. Everything else goes through `proxyJson` with a bearer token
 * attached by `upstreamAuth`.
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
 * only exists so the mismatch with `SESSION_MAX_AGE_SECONDS` (eight hours) is
 * visible in one place. Until the backend offers a refresh endpoint, a session
 * outlives its credential by a wide margin; see `docs/BACKEND-CONTRACT.md`.
 */
export const CORE_ACCESS_TOKEN_TTL_SECONDS = 900;

const loginResponseSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal("Bearer"),
  expiresIn: z.number().int().positive(),
});

const userResponseSchema = z.object({
  id: z.uuid(),
  email: z.email(),
});

export type CoreCredential = z.infer<typeof loginResponseSchema>;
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

  return parse(loginResponseSchema, body, "POST /auth/login");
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

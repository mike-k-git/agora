import "server-only";

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";

import { getSessionSecret } from "@/lib/auth/secret";

/**
 * A ballot pass: how long one open ballot panel may send a vote.
 *
 * The session lives for an hour of activity. A ballot is narrower: a panel opened and
 * left on a shared machine should stop being able to vote well before the session
 * ends, without signing anyone out. So opening a panel asks for a pass, the cast and
 * withdraw routes require one, and only the voter's "Continue" renews it.
 *
 * It only ever refuses. Core still checks the token, the frozen roster and the
 * deadline; a pass grants nothing on its own.
 */
export const BALLOT_PASS_SECONDS = 10 * 60;

const COOKIE = "ballot-pass";

/** Kept apart from the session token, which is signed with the same secret. */
const AUDIENCE = "agora:ballot-pass";

/** The routes of one motion's ballot, and nothing else, ever see its pass. */
function cookiePath(motionId: string): string {
  return `/api/motions/${encodeURIComponent(motionId)}/ballots`;
}

/** Issues a pass for one person and one motion, and returns how many seconds it lasts. */
export async function issueBallotPass(userId: string, motionId: string): Promise<number> {
  const expiresAt = Math.floor(Date.now() / 1000) + BALLOT_PASS_SECONDS;
  const token = await new SignJWT({ motionId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(getSessionSecret());

  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: cookiePath(motionId),
    maxAge: BALLOT_PASS_SECONDS,
  });
  return BALLOT_PASS_SECONDS;
}

/** Whether the request carries a live pass for this person and this motion. */
export async function hasBallotPass(userId: string, motionId: string): Promise<boolean> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return false;

  try {
    const { payload } = await jwtVerify(token, getSessionSecret(), {
      audience: AUDIENCE,
      subject: userId,
    });
    return payload.motionId === motionId;
  } catch {
    return false;
  }
}

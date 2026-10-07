import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";
import { z } from "zod";

// Accepted legacy user-capability profile; see #158's close-bound agreement.
export const VMS_USER_TOKEN_MAX_LIFETIME_SECONDS = 300;
export const VMS_USER_TOKEN_LEEWAY_SECONDS = 30;

export interface VmsUserTokenSigner {
  issueForMotion(input: { userId: string; closesAt: Date }): Promise<string>;
}

interface VmsUserTokenSignerOptions {
  privateKeyBase64: string;
  tokenLifetimeSeconds?: number;
  now?: () => Date;
}

export class InvalidVmsUserTokenInputError extends Error {
  constructor() {
    super("Invalid VMS user-token identity, deadline or clock");
    this.name = "InvalidVmsUserTokenInputError";
  }
}

export class VmsUserTokenDeadlineReachedError extends Error {
  constructor() {
    super("The voting capability deadline has been reached");
    this.name = "VmsUserTokenDeadlineReachedError";
  }
}

const userIdSchema = z.uuid();

// No runtime caller yet. A ballot bridge must authorize the active actor/frozen
// unit and load immutable motion data before calling this signer per operation.
export function createVmsUserTokenSigner({
  privateKeyBase64,
  tokenLifetimeSeconds = VMS_USER_TOKEN_MAX_LIFETIME_SECONDS,
  now = () => new Date(),
}: VmsUserTokenSignerOptions): VmsUserTokenSigner {
  if (!Number.isSafeInteger(tokenLifetimeSeconds) || tokenLifetimeSeconds < 1 ||
      tokenLifetimeSeconds > VMS_USER_TOKEN_MAX_LIFETIME_SECONDS) {
    throw new Error("VMS user-token lifetime must be between 1 and 300 seconds");
  }
  const privateKey = createPrivateKey({ key: Buffer.from(privateKeyBase64, "base64"), format: "pem" });
  if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("VMS user tokens require an ES256 P-256 private user key");
  }

  function clock(): number {
    const value = now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new InvalidVmsUserTokenInputError();
    return value.getTime();
  }

  return {
    async issueForMotion({ userId, closesAt }) {
      const subject = userIdSchema.safeParse(userId);
      if (!subject.success || !(closesAt instanceof Date) || !Number.isFinite(closesAt.getTime())) {
        throw new InvalidVmsUserTokenInputError();
      }
      // Capture the stored deadline once; a mutable Date supplied by a caller
      // must not extend the boundary while asynchronous signing is in flight.
      const closeMilliseconds = closesAt.getTime();
      const issuedMilliseconds = clock();
      const issuedAt = Math.floor(issuedMilliseconds / 1_000);
      const expiresAt = Math.min(
        issuedAt + tokenLifetimeSeconds,
        Math.floor(closeMilliseconds / 1_000) - VMS_USER_TOKEN_LEEWAY_SECONDS,
      );
      const effectiveDeadline = (expiresAt + VMS_USER_TOKEN_LEEWAY_SECONDS) * 1_000;
      const deadline = Math.min(closeMilliseconds, effectiveDeadline);
      if (issuedMilliseconds >= deadline) throw new VmsUserTokenDeadlineReachedError();

      // exp can precede iat during the final 30 seconds. This is intentional:
      // the accepted VMS verifier checks exp with leeway and only caps exp-iat.
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: "ES256", typ: "voting-user+jwt" })
        .setIssuer("core")
        .setSubject(subject.data.toLowerCase())
        .setAudience("cast-withdraw")
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .sign(privateKey);
      if (clock() >= deadline) throw new VmsUserTokenDeadlineReachedError();
      return token;
    },
  };
}

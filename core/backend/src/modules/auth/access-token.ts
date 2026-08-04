import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

export const ACCESS_TOKEN_TTL_SECONDS = 900;

const ACCESS_TOKEN_ISSUER = "agora-core";
const ACCESS_TOKEN_AUDIENCE = "agora-core-api";
const ACCESS_TOKEN_TYPE = "at+jwt";
const ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;
const ACCESS_TOKEN_CLAIMS = ["aud", "exp", "iat", "iss", "sub"];
const ACCESS_TOKEN_HEADERS = ["alg", "typ"];

const subjectSchema = z.string().uuid();

export interface AccessTokenService {
  issue(userId: string): Promise<string>;
  verify(token: string): Promise<string>;
}

export class InvalidAccessTokenError extends Error {
  constructor() {
    super("Invalid access token");
    this.name = "InvalidAccessTokenError";
  }
}

export function createAccessTokenService(
  secret: Uint8Array,
  now: () => Date = () => new Date(),
): AccessTokenService {
  if (secret.byteLength < 32) {
    throw new Error("The access-token secret must contain at least 32 bytes");
  }

  const signingKey = Uint8Array.from(secret);

  return {
    async issue(userId) {
      const issuedAt = Math.floor(now().getTime() / 1_000);

      return new SignJWT({})
        .setProtectedHeader({ alg: "HS256", typ: ACCESS_TOKEN_TYPE })
        .setIssuer(ACCESS_TOKEN_ISSUER)
        .setAudience(ACCESS_TOKEN_AUDIENCE)
        .setSubject(subjectSchema.parse(userId))
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + ACCESS_TOKEN_TTL_SECONDS)
        .sign(signingKey);
    },
    async verify(token) {
      try {
        const { payload, protectedHeader } = await jwtVerify(token, signingKey, {
          algorithms: ["HS256"],
          typ: ACCESS_TOKEN_TYPE,
          issuer: ACCESS_TOKEN_ISSUER,
          audience: ACCESS_TOKEN_AUDIENCE,
          requiredClaims: ["sub", "iat", "exp"],
          maxTokenAge: ACCESS_TOKEN_TTL_SECONDS,
          clockTolerance: ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS,
          currentDate: now(),
        });

        if (
          Object.keys(payload).sort().join(",") !==
            ACCESS_TOKEN_CLAIMS.join(",") ||
          Object.keys(protectedHeader).sort().join(",") !==
            ACCESS_TOKEN_HEADERS.join(",") ||
          protectedHeader.alg !== "HS256" ||
          protectedHeader.typ !== ACCESS_TOKEN_TYPE ||
          payload.aud !== ACCESS_TOKEN_AUDIENCE ||
          !Number.isInteger(payload.iat) ||
          !Number.isInteger(payload.exp) ||
          payload.exp! - payload.iat! !== ACCESS_TOKEN_TTL_SECONDS
        ) {
          throw new InvalidAccessTokenError();
        }

        return subjectSchema.parse(payload.sub);
      } catch {
        throw new InvalidAccessTokenError();
      }
    },
  };
}

import { createHash, randomBytes } from "node:crypto";

export const INVITE_TOKEN_BYTES = 32;
export const INVITE_TOKEN_LENGTH = 43;

export const INVITE_TOKEN_PATTERN =
  /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const HASH_DOMAIN = Buffer.from("agora-core:invite-token:v1\0", "utf8");

export interface IssuedInvitationToken {
  token: string;
  tokenHash: string;
}

export interface InvitationTokenService {
  generate(): IssuedInvitationToken;
  hash(token: string): string | null;
}

type GenerateBytes = (size: number) => Uint8Array;

export function isInvitationToken(token: string): boolean {
  if (!INVITE_TOKEN_PATTERN.test(token)) {
    return false;
  }

  const decoded = Buffer.from(token, "base64url");
  return (
    decoded.byteLength === INVITE_TOKEN_BYTES &&
    decoded.toString("base64url") === token
  );
}

function hashInvitationToken(token: string): string {
  return createHash("sha256")
    .update(HASH_DOMAIN)
    .update(token, "ascii")
    .digest("hex");
}

export function createInvitationTokenService(
  generateBytes: GenerateBytes = randomBytes,
): InvitationTokenService {
  return {
    generate() {
      const bytes = generateBytes(INVITE_TOKEN_BYTES);

      if (bytes.byteLength !== INVITE_TOKEN_BYTES) {
        throw new Error(
          `Invitation token generation must return ${INVITE_TOKEN_BYTES} bytes`,
        );
      }

      const token = Buffer.from(bytes).toString("base64url");
      return { token, tokenHash: hashInvitationToken(token) };
    },
    hash(token) {
      return isInvitationToken(token) ? hashInvitationToken(token) : null;
    },
  };
}
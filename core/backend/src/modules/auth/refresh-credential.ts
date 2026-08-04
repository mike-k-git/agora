import { createHash, randomBytes } from "node:crypto";

export const REFRESH_CREDENTIAL_BYTES = 32;
export const REFRESH_CREDENTIAL_LENGTH = 43;

export const REFRESH_CREDENTIAL_PATTERN =
  /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const HASH_DOMAIN = Buffer.from(
  "agora-core:refresh-credential:v1\0",
  "utf8",
);

export interface IssuedRefreshCredential {
  token: string;
  tokenHash: string;
}

export interface RefreshCredentialService {
  generate(): IssuedRefreshCredential;
  hash(token: string): string | null;
}

type GenerateBytes = (size: number) => Uint8Array;

export function isRefreshCredential(token: string): boolean {
  if (!REFRESH_CREDENTIAL_PATTERN.test(token)) {
    return false;
  }

  const decoded = Buffer.from(token, "base64url");
  return (
    decoded.byteLength === REFRESH_CREDENTIAL_BYTES &&
    decoded.toString("base64url") === token
  );
}

function hashRefreshCredential(token: string): string {
  return createHash("sha256")
    .update(HASH_DOMAIN)
    .update(token, "ascii")
    .digest("hex");
}

export function createRefreshCredentialService(
  generateBytes: GenerateBytes = randomBytes,
): RefreshCredentialService {
  return {
    generate() {
      const bytes = generateBytes(REFRESH_CREDENTIAL_BYTES);

      if (bytes.byteLength !== REFRESH_CREDENTIAL_BYTES) {
        throw new Error(
          `Refresh credential generation must return ${REFRESH_CREDENTIAL_BYTES} bytes`,
        );
      }

      const token = Buffer.from(bytes).toString("base64url");
      return { token, tokenHash: hashRefreshCredential(token) };
    },
    hash(token) {
      return isRefreshCredential(token) ? hashRefreshCredential(token) : null;
    },
  };
}

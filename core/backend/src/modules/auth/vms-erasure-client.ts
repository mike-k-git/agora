import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";
import { z } from "zod";

import type { AccountErasureDeliveryEvent } from "./erasure-delivery-repository";

export type ErasureDeliveryResult =
  | { kind: "delivered" }
  | { kind: "blocked" | "retry"; errorCode: string };

export interface VmsErasureClient {
  readonly requestTimeoutMs: number;
  deliver(event: AccountErasureDeliveryEvent): Promise<ErasureDeliveryResult>;
}

interface VmsErasureClientOptions {
  baseUrl: string;
  privateKeyBase64: string;
  issuer: string;
  requestTimeoutMs: number;
  tokenLifetimeSeconds?: number;
  now?: () => Date;
  fetch?: typeof fetch;
}

const lowercaseUuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
const eventSchema = z.object({
  eventId: lowercaseUuid,
  type: z.literal("core.account-erased.v1"),
  schemaVersion: z.literal(1),
  subjectId: lowercaseUuid,
  erasedAt: z.date(),
});
const lockError = z.object({ detail: z.literal("lock is not available") }).strict();

function invalidResponse(): ErasureDeliveryResult {
  return { kind: "blocked", errorCode: "invalid_erasure_response" };
}

export function createVmsErasureClient({
  baseUrl,
  privateKeyBase64,
  issuer,
  requestTimeoutMs,
  tokenLifetimeSeconds = 300,
  now = () => new Date(),
  fetch: fetchImplementation = fetch,
}: VmsErasureClientOptions): VmsErasureClient {
  const base = new URL(baseUrl);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid VMS erasure base URL");
  }
  if (issuer !== "core" || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 ||
      requestTimeoutMs > 4_294_967_295 || !Number.isSafeInteger(tokenLifetimeSeconds) || tokenLifetimeSeconds < 1) {
    throw new Error("Invalid VMS erasure issuer, timeout or token lifetime");
  }
  const privateKey = createPrivateKey({ key: Buffer.from(privateKeyBase64, "base64"), format: "pem" });
  if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("VMS erasure requires a dedicated ES256 P-256 private key");
  }
  const prefix = `${base.href.replace(/\/+$/u, "")}/internal/v1/account-erasures`;

  return {
    requestTimeoutMs,
    async deliver(event) {
      const parsed = eventSchema.safeParse(event);
      if (!parsed.success) return { kind: "blocked", errorCode: "invalid_erasure_event" };
      const { eventId, erasedAt, ...fields } = parsed.data;
      const body = JSON.stringify({ ...fields, erasedAt: erasedAt.toISOString() });
      let token: string;
      try {
        const issuedAt = Math.floor(now().getTime() / 1_000);
        if (!Number.isSafeInteger(issuedAt + tokenLifetimeSeconds)) throw new Error("Invalid expiration");
        token = await new SignJWT({})
          .setProtectedHeader({ alg: "ES256", typ: "voting-erasure+jwt" })
          .setIssuer(issuer)
          .setSubject("core")
          .setAudience("account-erasure")
          .setExpirationTime(issuedAt + tokenLifetimeSeconds)
          .sign(privateKey);
      } catch {
        // Local signing failures are operator-required, never transport retries.
        return { kind: "blocked", errorCode: "erasure_signing_failure" };
      }

      const signal = AbortSignal.timeout(requestTimeoutMs);
      let response: Response;
      try {
        response = await fetchImplementation(`${prefix}/${eventId}`, {
          method: "PUT",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body,
          signal,
          redirect: "error",
        });
      } catch {
        return { kind: "retry", errorCode: "transport_failure" };
      }

      // Both 409s and all 500s/validation/auth failures stop this event. Do not
      // read/log potentially personal error bodies or retry on a broken body.
      if ([401, 403, 409, 422].includes(response.status) || response.status === 500) {
        void response.body?.cancel().catch(() => {});
        return { kind: "blocked", errorCode: `http_${response.status}` };
      }
      if (![204, 503].includes(response.status)) {
        void response.body?.cancel().catch(() => {});
        return invalidResponse();
      }
      try {
        if (response.status === 204) {
          const text = await response.text();
          const contentLength = response.headers.get("content-length");
          return text === "" && (contentLength === null || /^0+$/u.test(contentLength))
            ? { kind: "delivered" }
            : invalidResponse();
        }
        const error = lockError.safeParse(await response.json());
        return error.success ? { kind: "retry", errorCode: "lock_unavailable" } : invalidResponse();
      } catch (error) {
        return signal.aborted || !(error instanceof SyntaxError)
          ? { kind: "retry", errorCode: "response_transport_failure" }
          : invalidResponse();
      }
    },
  };
}

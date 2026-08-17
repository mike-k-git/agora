import { createPrivateKey, type KeyObject } from "node:crypto";

import { SignJWT } from "jose";

import type {
  AccountErasureDeliveryEvent,
} from "./erasure-delivery-repository";

export type ErasureDeliveryResult =
  | { kind: "delivered" }
  | { kind: "duplicate" }
  | { kind: "blocked"; errorCode: string }
  | { kind: "retry"; errorCode: string };

export interface VmsErasureClient {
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

const ERASURE_AUDIENCE = "account-erasure";
const ERASURE_TOKEN_TYPE = "voting-service+jwt";

function importPrivateKey(privateKeyBase64: string): KeyObject {
  return createPrivateKey({
    key: Buffer.from(privateKeyBase64, "base64"),
    format: "pem",
  });
}

async function readDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "detail" in body &&
      typeof body.detail === "string"
    ) {
      return body.detail;
    }
  } catch {
    // The status code still determines the retry class.
  }

  return null;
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
  const normalizedBaseUrl = baseUrl.replace(/\/+$/u, "");
  const privateKey = importPrivateKey(privateKeyBase64);

  async function token(): Promise<string> {
    const issuedAt = Math.floor(now().getTime() / 1_000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "ES256", typ: ERASURE_TOKEN_TYPE })
      .setIssuer(issuer)
      .setSubject("core")
      .setAudience(ERASURE_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + tokenLifetimeSeconds)
      .sign(privateKey);
  }

  return {
    async deliver(event) {
      const url = `${normalizedBaseUrl}/internal/v1/account-erasures/${event.eventId}`;
      const body = JSON.stringify({
        type: event.type,
        schemaVersion: event.schemaVersion,
        subjectId: event.subjectId,
        erasedAt: event.erasedAt.toISOString(),
      });

      let response: Response;
      try {
        response = await fetchImplementation(url, {
          method: "PUT",
          headers: {
            authorization: `Bearer ${await token()}`,
            "content-type": "application/json",
          },
          body,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch {
        return { kind: "retry", errorCode: "transport_failure" };
      }

      if (response.status === 204) {
        return { kind: "delivered" };
      }

      if (response.status === 409) {
        return (await readDetail(response)) === "subject_already_erased"
          ? { kind: "duplicate" }
          : { kind: "blocked", errorCode: "http_409_conflict" };
      }

      if (response.status >= 500) {
        return { kind: "retry", errorCode: `http_${response.status}` };
      }

      return { kind: "blocked", errorCode: `http_${response.status}` };
    },
  };
}

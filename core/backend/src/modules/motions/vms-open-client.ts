import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";
import { z } from "zod";

import {
  serializeMotionOpen,
  type FrozenMotionOpenSnapshot,
} from "./open-payload";

export type MotionOpenResult =
  | { kind: "success"; txHash: string }
  | {
      kind: "retry" | "retry-or-cancel" | "conflict" | "cancelled" | "operator";
      errorCode: string;
    };

export interface VmsOpenClient {
  readonly requestTimeoutMs: number;
  open(snapshot: FrozenMotionOpenSnapshot): Promise<MotionOpenResult>;
}

interface VmsOpenClientOptions {
  baseUrl: string;
  privateKeyBase64: string;
  requestTimeoutMs: number;
  tokenLifetimeSeconds?: number;
  now?: () => Date;
  fetch?: typeof fetch;
}

const successBody = z.object({
  tx_hash: z.string().length(64).regex(/^[0-9a-f]{64}$/u),
}).strict();
const errorBody = z.object({ detail: z.string() }).strict();
const conflictDetails = new Map<string, string>([
  ["motion exists with different parameters", "different_parameters"],
  ["motion exists with different roster", "different_roster"],
]);
const cancellationDetails = new Map<string, string>([
  ["motion is cancelled", "motion_cancelled"],
  ["motion was cancelled during anchoring", "cancelled_during_anchoring"],
]);
const operatorDetails = new Map<string, string>([
  [
    "local commitment does not match on-chain commitment",
    "chain_commitment_mismatch",
  ],
  [
    "motion already has a proof row with a different commitment",
    "proof_commitment_mismatch",
  ],
]);
const retryDetails = new Map<string, string>([
  ["lock is not available", "lock_unavailable"],
  ["anchoring did not complete, motion is in 'anchoring'", "anchoring_incomplete"],
]);

function invalidResponse(): MotionOpenResult {
  return { kind: "operator", errorCode: "invalid_open_response" };
}

export function createVmsOpenClient({
  baseUrl,
  privateKeyBase64,
  requestTimeoutMs,
  tokenLifetimeSeconds = 240,
  now = () => new Date(),
  fetch: fetchImplementation = fetch,
}: VmsOpenClientOptions): VmsOpenClient {
  const base = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error("Invalid VMS base URL");
  }
  if (
    !Number.isInteger(requestTimeoutMs) ||
    requestTimeoutMs <= 0 ||
    requestTimeoutMs > 4_294_967_295 ||
    !Number.isSafeInteger(tokenLifetimeSeconds) ||
    tokenLifetimeSeconds <= 0
  ) {
    throw new Error("VMS OPEN timeout and token lifetime must be positive integers");
  }
  const privateKey = createPrivateKey({
    key: Buffer.from(privateKeyBase64, "base64"),
    format: "pem",
  });
  if (
    privateKey.asymmetricKeyType !== "ec" ||
    privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("VMS OPEN requires an ES256 P-256 private key");
  }
  const url = `${base.href.replace(/\/+$/u, "")}/motions/open`;

  return {
    requestTimeoutMs,
    async open(snapshot) {
      const body = JSON.stringify(serializeMotionOpen(snapshot));
      const issuedAt = Math.floor(now().getTime() / 1_000);
      if (!Number.isSafeInteger(issuedAt + tokenLifetimeSeconds)) {
        throw new Error("Invalid VMS OPEN token expiration time");
      }
      // Signing/configuration failures are local failures, never transport retries.
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: "ES256", typ: "voting-service+jwt" })
        .setIssuer("core")
        .setSubject("core")
        .setAudience("open-seal")
        .setExpirationTime(issuedAt + tokenLifetimeSeconds)
        .sign(privateKey);
      const signal = AbortSignal.timeout(requestTimeoutMs);
      let response: Response;
      try {
        response = await fetchImplementation(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body,
          signal,
          redirect: "error",
        });
      } catch {
        return { kind: "retry", errorCode: "transport_failure" };
      }

      // These statuses never permit automatic retry, even with a broken body.
      if ([401, 403, 422, 500].includes(response.status)) {
        void response.body?.cancel().catch(() => {});
        return { kind: "operator", errorCode: `http_${response.status}` };
      }
      if (![200, 409, 503].includes(response.status)) {
        void response.body?.cancel().catch(() => {});
        return invalidResponse();
      }

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch (error) {
        return signal.aborted || !(error instanceof SyntaxError)
          ? { kind: "retry", errorCode: "response_transport_failure" }
          : invalidResponse();
      }
      if (response.status === 200) {
        const success = successBody.safeParse(parsed);
        return success.success
          ? { kind: "success", txHash: success.data.tx_hash }
          : invalidResponse();
      }
      const error = errorBody.safeParse(parsed);
      if (!error.success) return invalidResponse();
      const detail = error.data.detail;
      if (response.status === 409) {
        const conflict = conflictDetails.get(detail);
        if (conflict !== undefined) return { kind: "conflict", errorCode: conflict };
        const cancellation = cancellationDetails.get(detail);
        if (cancellation !== undefined) {
          return { kind: "cancelled", errorCode: cancellation };
        }
        const operator = operatorDetails.get(detail);
        if (operator !== undefined) return { kind: "operator", errorCode: operator };
      } else {
        const retry = retryDetails.get(detail);
        if (retry !== undefined) return { kind: "retry", errorCode: retry };
        if (detail === "anchor wallet has insufficient funds, motion is in 'anchoring'") {
          return { kind: "retry-or-cancel", errorCode: "anchor_insufficient_funds" };
        }
      }
      // Unknown outcomes remain operator-required; no remote detail is logged.
      // None of these classes alone proves an OPEN/erasure ordering barrier safe.
      return invalidResponse();
    },
  };
}

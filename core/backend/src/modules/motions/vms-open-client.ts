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
  ["chain_unavailable", "chain_unavailable"],
]);

// A response limit is a local consumer bound, not a new provider wire schema.
const MAX_RESPONSE_BYTES = 16_384;
class InvalidOpenResponse extends Error {}
function cancel(body: { cancel(): Promise<unknown> } | null | undefined): void {
  try { void body?.cancel().catch(() => {}); } catch { /* Cleanup cannot replace the outcome. */ }
}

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
      const controller = new AbortController();
      const deadline = performance.now() + requestTimeoutMs;
      const expired = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("VMS OPEN deadline")), { once: true });
      });
      void expired.catch(() => {});
      // Preserve the existing option range without Node's oversized-timer clamp.
      let timer: ReturnType<typeof setTimeout>;
      const arm = () => {
        const remaining = deadline - performance.now();
        if (remaining <= 0) controller.abort();
        else timer = setTimeout(arm, Math.min(Math.ceil(remaining), 2_147_483_647));
      };
      arm();
      const overdue = () => controller.signal.aborted || performance.now() >= deadline;
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const body = JSON.stringify(serializeMotionOpen(snapshot));
        const issuedAt = Math.floor(now().getTime() / 1_000);
        if (!Number.isSafeInteger(issuedAt) || issuedAt < 0 || !Number.isSafeInteger(issuedAt + tokenLifetimeSeconds)) {
          throw new Error("Invalid VMS OPEN token expiration time");
        }
        // Signing/configuration failures are local failures, never transport retries.
        if (overdue()) throw new Error("VMS OPEN preparation deadline");
        const token = await Promise.race([new SignJWT({})
          .setProtectedHeader({ alg: "ES256", typ: "voting-service+jwt" })
          .setIssuer("core")
          .setSubject("core")
          .setAudience("open-seal")
          .setExpirationTime(issuedAt + tokenLifetimeSeconds)
          .sign(privateKey), expired]);
        const beforeSend = Math.floor(now().getTime() / 1_000);
        if (!Number.isSafeInteger(beforeSend) || beforeSend < issuedAt || beforeSend >= issuedAt + tokenLifetimeSeconds) {
          throw new Error("Invalid VMS OPEN credential age");
        }
        if (overdue()) throw new Error("VMS OPEN preparation deadline");
        try {
          const pending = fetchImplementation(url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body,
            signal: controller.signal,
            redirect: "error",
          }).then((received) => {
            if (overdue()) cancel(received.body);
            return received;
          });
          response = await Promise.race([pending, expired]);
          if (overdue()) return { kind: "retry", errorCode: "transport_failure" };
        } catch {
          return { kind: "retry", errorCode: "transport_failure" };
        }

        // These statuses never permit automatic retry, even with a broken body.
        if ([401, 403, 422, 500].includes(response.status)) {
          return { kind: "operator", errorCode: `http_${response.status}` };
        }
        if (![200, 409, 503].includes(response.status)) {
          return invalidResponse();
        }

        let parsed: unknown;
        try {
          reader = response.body?.getReader();
          const read = async () => {
            let bytes = 0, text = "";
            const decoder = new TextDecoder("utf-8", { fatal: true });
            while (reader) {
              const chunk = await reader.read();
              if (overdue()) throw new Error("VMS OPEN body deadline");
              if (chunk.done) break;
              bytes += chunk.value.byteLength;
              if (bytes > MAX_RESPONSE_BYTES) throw new InvalidOpenResponse();
              try { text += decoder.decode(chunk.value, { stream: true }); }
              catch { throw new InvalidOpenResponse(); }
            }
            try { return text + decoder.decode(); }
            catch { throw new InvalidOpenResponse(); }
          };
          const text = await Promise.race([read(), expired]);
          if (overdue()) throw new Error("VMS OPEN body deadline");
          parsed = JSON.parse(text);
          if (overdue()) throw new Error("VMS OPEN parse deadline");
        } catch (error) {
          return overdue() || !(error instanceof SyntaxError || error instanceof InvalidOpenResponse)
            ? { kind: "retry", errorCode: "response_transport_failure" }
            : invalidResponse();
        }
        if (response.status === 200) {
          const success = successBody.safeParse(parsed);
          if (overdue()) return { kind: "retry", errorCode: "response_transport_failure" };
          return success.success
            ? { kind: "success", txHash: success.data.tx_hash }
            : invalidResponse();
        }
        const error = errorBody.safeParse(parsed);
        if (overdue()) return { kind: "retry", errorCode: "response_transport_failure" };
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
      } finally {
        clearTimeout(timer!);
        cancel(reader ?? response?.body);
        controller.abort();
      }
    },
  };
}

import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";
import { z } from "zod";

import { parseVmsMotionState, type MotionStateReadResult } from "./state-reconciliation";

export type VmsStateReadResult = MotionStateReadResult | {
  kind: "operator";
  errorCode: "state_signing_failure" | "state_transport_failure" | "state_response_failure";
};

export interface VmsStateClient {
  readonly requestTimeoutMs: number;
  read(motionId: string): Promise<VmsStateReadResult>;
}

// Inactive authenticated observation only. No caller authorization, retries,
// persistence, logging, dispatch or lifecycle promotion. Runtime must supply a
// trusted deployment URL/key, never browser-provided connection configuration.
export function createVmsStateClient({
  baseUrl, privateKeyBase64, requestTimeoutMs, now = () => new Date(), fetch: send = fetch,
}: {
  baseUrl: string;
  privateKeyBase64: string;
  requestTimeoutMs: number;
  now?: () => Date;
  fetch?: typeof fetch;
}): VmsStateClient {
  let base: URL;
  try { base = new URL(baseUrl); } catch { throw new Error("Invalid VMS state base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid VMS state base URL");
  }
  // Keep the explicit total budget shorter than the existing 240-second service
  // credential. There is no production default or provider response-time promise.
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs >= 240_000) {
    throw new Error("Invalid VMS state timeout");
  }
  let privateKey: ReturnType<typeof createPrivateKey>;
  try {
    privateKey = createPrivateKey({ key: Buffer.from(privateKeyBase64, "base64"), format: "pem" });
    if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error();
    }
  } catch { throw new Error("VMS state requires an ES256 P-256 private key"); }
  const prefix = base.href.replace(/\/+$/u, "");

  return {
    requestTimeoutMs,
    async read(motionId) {
      if (!z.uuid().safeParse(motionId).success) return { kind: "operator", errorCode: "invalid_state_context" };
      // Capture the primitive target before any await. No HTTP spans DB locks.
      const target = motionId;
      const controller = new AbortController();
      const deadline = performance.now() + requestTimeoutMs;
      const expired = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("State read deadline")), { once: true });
      });
      void expired.catch(() => {});
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
      const overdue = () => controller.signal.aborted || performance.now() >= deadline;
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        let token: string;
        try {
          const issuedAt = Math.floor(now().getTime() / 1_000);
          const expiresAt = issuedAt + 240;
          if (!Number.isSafeInteger(issuedAt) || issuedAt < 0 || !Number.isSafeInteger(expiresAt)) throw new Error();
          token = await Promise.race([
            new SignJWT({})
              .setProtectedHeader({ alg: "ES256", typ: "voting-service+jwt" })
              .setIssuer("core").setSubject("core").setAudience("open-seal")
              .setExpirationTime(expiresAt).sign(privateKey),
            expired,
          ]);
          const beforeSend = Math.floor(now().getTime() / 1_000);
          if (overdue() || !Number.isSafeInteger(beforeSend) || beforeSend < issuedAt || beforeSend >= expiresAt) throw new Error();
        } catch { return { kind: "operator", errorCode: "state_signing_failure" }; }

        try {
          const pending = send(`${prefix}/motions/${target}`, {
            method: "GET", headers: { authorization: `Bearer ${token}` },
            signal: controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
          }).then((received) => {
            if (controller.signal.aborted) void received.body?.cancel().catch(() => {});
            return received;
          });
          response = await Promise.race([pending, expired]);
          if (overdue()) return { kind: "operator", errorCode: "state_transport_failure" };
        } catch { return { kind: "operator", errorCode: "state_transport_failure" }; }

        // Never wait for or expose an upstream error body. Authentication/unknown
        // motion/5xx remain operator outcomes, not permission to recreate OPEN.
        if (response.status !== 200) return parseVmsMotionState(target, response.status, undefined);
        let value: unknown;
        try {
          reader = response.body?.getReader();
          const read = async () => {
            let bytes = 0;
            let text = "";
            const decoder = new TextDecoder("utf-8", { fatal: true });
            while (reader) {
              const chunk = await reader.read();
              if (chunk.done) break;
              bytes += chunk.value.byteLength;
              if (bytes > 16_384) throw new Error();
              text += decoder.decode(chunk.value, { stream: true });
            }
            return text + decoder.decode();
          };
          const text = await Promise.race([read(), expired]);
          if (overdue()) throw new Error();
          value = JSON.parse(text);
        } catch { return { kind: "operator", errorCode: "state_response_failure" }; }
        return parseVmsMotionState(target, response.status, value);
      } finally {
        clearTimeout(timer);
        // An uncooperative injected transport/body cancellation cannot extend the
        // deadline. Late headers are discarded/cancelled; never used as evidence.
        if (reader) void reader.cancel().catch(() => {});
        else void response?.body?.cancel().catch(() => {});
        controller.abort();
      }
    },
  };
}

import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";
import { z } from "zod";

import { classifyClosingResponse } from "./closing-response";

declare const preparedSeal: unique symbol;
/** Opaque, client-bound, one-use local handle. Contains no enumerable credential. */
export type PreparedSeal = Readonly<{ [preparedSeal]: true }>;
export type SealNotSent = { kind: "not-sent"; errorCode:
  | "invalid_seal_target" | "invalid_seal_clock" | "invalid_seal_preparation"
  | "seal_signing_failure" | "seal_deadline_reached" | "seal_credential_expired" };
export type SealPreparation = { kind: "prepared"; request: PreparedSeal } | SealNotSent;
export type SealObservation =
  | { kind: "anchor-receipt"; txHash: string }
  | { kind: "documented-retry" | "reconcile-required" | "operator-required"; errorCode: string }
  | { kind: "transport-unknown"; errorCode: "seal_transport_failure" | "seal_response_transport_failure" }
  | SealNotSent;

export interface VmsSealClient {
  readonly requestTimeoutMs: number;
  prepare(motionId: string): Promise<SealPreparation>;
  send(request: PreparedSeal): Promise<SealObservation>;
}

class InvalidSealResponse extends Error {}
function cancel(body: { cancel(): Promise<unknown> } | null | undefined): void {
  try { void body?.cancel().catch(() => {}); } catch { /* Cleanup must not extend or replace an outcome. */ }
}
function budget(milliseconds: number) {
  const controller = new AbortController();
  const expired = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("SEAL deadline")), { once: true });
  });
  void expired.catch(() => {});
  const timer = setTimeout(() => controller.abort(), Math.ceil(milliseconds));
  return { controller, expired, stop() { clearTimeout(timer); controller.abort(); } };
}

// Inactive transport only. A prepared handle is not DB authority to dispatch.
// Future orchestration must grant fenced permission between prepare and send,
// without holding a DB transaction over either signing or HTTP.
export function createVmsSealClient({
  baseUrl, privateKeyBase64, requestTimeoutMs, now = () => new Date(), fetch: send = fetch,
}: {
  baseUrl: string; privateKeyBase64: string; requestTimeoutMs: number;
  now?: () => Date; fetch?: typeof fetch;
}): VmsSealClient {
  let base: URL;
  try { base = new URL(baseUrl); } catch { throw new Error("Invalid VMS SEAL base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid VMS SEAL base URL");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs >= 240_000) {
    throw new Error("Invalid VMS SEAL timeout");
  }
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = createPrivateKey({ key: Buffer.from(privateKeyBase64, "base64"), format: "pem" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
  } catch { throw new Error("VMS SEAL requires an ES256 P-256 private key"); }
  const prefix = base.href.replace(/\/+$/u, "");
  const prepared = new WeakMap<PreparedSeal, Readonly<{
    url: string; token: string; issuedAt: number; expiresAt: number; deadline: number;
  }>>();
  function clock(): number {
    const value = Math.floor(now().getTime() / 1_000);
    if (!Number.isSafeInteger(value) || value < 0) throw new Error();
    return value;
  }

  return {
    requestTimeoutMs,
    async prepare(motionId) {
      const target = z.uuid().transform((id) => id.toLowerCase()).safeParse(motionId);
      if (!target.success) return { kind: "not-sent", errorCode: "invalid_seal_target" };
      const deadline = performance.now() + requestTimeoutMs;
      let issuedAt: number;
      try { issuedAt = clock(); } catch { return { kind: "not-sent", errorCode: "invalid_seal_clock" }; }
      const expiresAt = issuedAt + 240;
      if (!Number.isSafeInteger(expiresAt)) return { kind: "not-sent", errorCode: "invalid_seal_clock" };
      const timing = budget(requestTimeoutMs);
      try {
        const token = await Promise.race([
          new SignJWT({}).setProtectedHeader({ alg: "ES256", typ: "voting-service+jwt" })
            .setIssuer("core").setSubject("core").setAudience("open-seal")
            .setExpirationTime(expiresAt).sign(key),
          timing.expired,
        ]);
        if (timing.controller.signal.aborted || performance.now() >= deadline) return { kind: "not-sent", errorCode: "seal_deadline_reached" };
        let current: number;
        try { current = clock(); } catch { return { kind: "not-sent", errorCode: "invalid_seal_clock" }; }
        if (current < issuedAt || current >= expiresAt) return { kind: "not-sent", errorCode: "seal_credential_expired" };
        if (performance.now() >= deadline) return { kind: "not-sent", errorCode: "seal_deadline_reached" };
        const request = Object.freeze(Object.create(null)) as PreparedSeal;
        prepared.set(request, Object.freeze({ url: `${prefix}/motions/${target.data}/seal`, token, issuedAt, expiresAt, deadline }));
        return { kind: "prepared", request };
      } catch {
        return { kind: "not-sent", errorCode: timing.controller.signal.aborted || performance.now() >= deadline
          ? "seal_deadline_reached" : "seal_signing_failure" };
      } finally { timing.stop(); }
    },
    async send(request) {
      const attempt = typeof request === "object" && request !== null ? prepared.get(request) : undefined;
      if (!attempt) return { kind: "not-sent", errorCode: "invalid_seal_preparation" };
      // Consume synchronously before the first await, including concurrent sends.
      // No second send is allowed even if this operation fails before fetch.
      prepared.delete(request);
      const remaining = attempt.deadline - performance.now();
      if (remaining <= 0) return { kind: "not-sent", errorCode: "seal_deadline_reached" };
      const timing = budget(remaining);
      const overdue = () => timing.controller.signal.aborted || performance.now() >= attempt.deadline;
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        let current: number;
        try { current = clock(); } catch { return { kind: "not-sent", errorCode: "invalid_seal_clock" }; }
        if (current < attempt.issuedAt || current >= attempt.expiresAt) return { kind: "not-sent", errorCode: "seal_credential_expired" };
        // Final local gate after timer setup and any synchronous clock work. The
        // following fetch entry is still not an atomic remote/DB reservation.
        if (overdue()) return { kind: "not-sent", errorCode: "seal_deadline_reached" };
        try {
          const pending = send(attempt.url, {
            method: "POST", headers: { authorization: `Bearer ${attempt.token}` },
            signal: timing.controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
          }).then((received) => { if (timing.controller.signal.aborted) cancel(received.body); return received; });
          response = await Promise.race([pending, timing.expired]);
          if (overdue()) return { kind: "transport-unknown", errorCode: "seal_transport_failure" };
        } catch { return { kind: "transport-unknown", errorCode: "seal_transport_failure" }; }
        const status = response.status;
        let text = "";
        if ([200, 409, 503].includes(status)) {
          try {
            reader = response.body?.getReader();
            const read = async () => {
              let bytes = 0, value = "";
              const decoder = new TextDecoder("utf-8", { fatal: true });
              const decode = (chunk?: Uint8Array, stream = false) => {
                try { return decoder.decode(chunk, { stream }); } catch { throw new InvalidSealResponse(); }
              };
              while (reader) {
                const chunk = await reader.read();
                if (chunk.done) break;
                bytes += chunk.value.byteLength;
                if (bytes > 16_384) throw new InvalidSealResponse();
                value += decode(chunk.value, true);
              }
              return value + decode();
            };
            text = await Promise.race([read(), timing.expired]);
            if (overdue()) return { kind: "transport-unknown", errorCode: "seal_response_transport_failure" };
          } catch (error) {
            return error instanceof InvalidSealResponse
              ? { kind: "operator-required", errorCode: "invalid_seal_response" }
              : { kind: "transport-unknown", errorCode: "seal_response_transport_failure" };
          }
        }
        // Status-first classifier never waits for an authentication/integrity/5xx
        // error body. A wire receipt is not persisted or finalized here.
        const result = classifyClosingResponse("seal", status, text);
        if (result.kind === "success" && result.operation === "seal") return { kind: "anchor-receipt", txHash: result.txHash };
        if (result.kind === "retry") return { kind: "documented-retry", errorCode: result.errorCode };
        if (result.kind === "reconcile") return { kind: "reconcile-required", errorCode: result.errorCode };
        return { kind: "operator-required", errorCode: "errorCode" in result ? result.errorCode : "invalid_seal_response" };
      } finally {
        cancel(reader ?? response?.body);
        timing.stop();
      }
    },
  };
}

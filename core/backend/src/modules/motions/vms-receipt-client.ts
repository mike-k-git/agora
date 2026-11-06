import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";
import { z } from "zod";

import { receiptSchema, type Receipt } from "./receipt-evidence";

const contextSchema = z.strictObject({ motionId: z.uuid(), unitId: z.uuid() });
const missingBallot = z.strictObject({ detail: z.literal("unit never voted or withdrew") });
export type VmsReceiptRead =
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "missing" }
  | { kind: "unavailable" };

export interface VmsReceiptClient {
  read(target: { motionId: string; unitId: string }): Promise<VmsReceiptRead>;
}

export function createVmsReceiptClient({ baseUrl, privateKeyBase64, requestTimeoutMs, now = () => new Date(), fetch: send = fetch }: {
  baseUrl: string; privateKeyBase64: string; requestTimeoutMs: number;
  now?: () => Date; fetch?: typeof fetch;
}): VmsReceiptClient {
  let base: URL;
  try { base = new URL(baseUrl); } catch { throw new Error("Invalid VMS receipt base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid VMS receipt base URL");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs >= 240_000) {
    throw new Error("Invalid VMS receipt timeout");
  }
  let privateKey: ReturnType<typeof createPrivateKey>;
  try {
    privateKey = createPrivateKey({ key: Buffer.from(privateKeyBase64, "base64"), format: "pem" });
    if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
  } catch { throw new Error("VMS receipt requires an ES256 P-256 private key"); }
  const prefix = base.href.replace(/\/+$/u, "");

  return {
    async read(context) {
      const parsed = contextSchema.safeParse(context);
      if (!parsed.success) return { kind: "unavailable" };
      // Copy primitive identifiers before any signing/HTTP await.
      const target = parsed.data;
      const controller = new AbortController();
      const deadline = performance.now() + requestTimeoutMs;
      const expired = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("Receipt read deadline")), { once: true });
      });
      void expired.catch(() => {});
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
      const overdue = () => controller.signal.aborted || performance.now() >= deadline;
      let response: Response | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        let token: string;
        try {
          const issuedAt = Math.floor(now().getTime() / 1_000), expiresAt = issuedAt + 240;
          if (!Number.isSafeInteger(issuedAt) || issuedAt < 0 || !Number.isSafeInteger(expiresAt)) throw new Error();
          token = await Promise.race([
            new SignJWT({}).setProtectedHeader({ alg: "ES256", typ: "voting-service+jwt" })
              .setIssuer("core").setSubject("core").setAudience("open-seal")
              .setExpirationTime(expiresAt).sign(privateKey),
            expired,
          ]);
          const beforeSend = Math.floor(now().getTime() / 1_000);
          if (overdue() || !Number.isSafeInteger(beforeSend) || beforeSend < issuedAt || beforeSend >= expiresAt) throw new Error();
        } catch { return { kind: "unavailable" }; }

        try {
          const pending = send(`${prefix}/motions/${target.motionId}/receipt/${target.unitId}`, {
            method: "GET", headers: { authorization: `Bearer ${token}` },
            signal: controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
          }).then((received) => {
            if (controller.signal.aborted) void received.body?.cancel().catch(() => {});
            return received;
          });
          response = await Promise.race([pending, expired]);
          if (overdue()) return { kind: "unavailable" };
        } catch { return { kind: "unavailable" }; }

        if (response.status !== 200 && response.status !== 404) return { kind: "unavailable" };
        let value: unknown;
        try {
          reader = response.body?.getReader();
          const read = async () => {
            let bytes = 0, text = "";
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
        } catch { return { kind: "unavailable" }; }
        if (response.status === 404) {
          return missingBallot.safeParse(value).success ? { kind: "missing" } : { kind: "unavailable" };
        }
        const receipt = receiptSchema.safeParse(value);
        return receipt.success ? { kind: "receipt", receipt: receipt.data } : { kind: "unavailable" };
      } finally {
        clearTimeout(timer);
        if (reader) void reader.cancel().catch(() => {});
        else void response?.body?.cancel().catch(() => {});
        controller.abort();
      }
    },
  };
}

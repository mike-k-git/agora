import { createPrivateKey } from "node:crypto";

import { SignJWT } from "jose";

export function createVmsServiceRead({ baseUrl, privateKeyBase64, requestTimeoutMs, maxBytes, acceptedStatuses, now = () => new Date(), fetch: send = fetch }: {
  baseUrl: string; privateKeyBase64: string; requestTimeoutMs: number;
  maxBytes: number; acceptedStatuses: readonly number[];
  now?: () => Date; fetch?: typeof fetch;
}) {
  let base: URL;
  try { base = new URL(baseUrl); } catch { throw new Error("Invalid VMS service read base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid VMS service read base URL");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs >= 240_000) {
    throw new Error("Invalid VMS service read timeout");
  }
  let privateKey: ReturnType<typeof createPrivateKey>;
  try {
    privateKey = createPrivateKey({ key: Buffer.from(privateKeyBase64, "base64"), format: "pem" });
    if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
  } catch { throw new Error("VMS service read requires an ES256 P-256 private key"); }
  const prefix = base.href.replace(/\/+$/u, "");

  return async (path: string): Promise<{ status: number; body: unknown } | undefined> => {
    const controller = new AbortController();
    const deadline = performance.now() + requestTimeoutMs;
    const expired = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("VMS read deadline")), { once: true });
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
      } catch { return undefined; }

      try {
        const pending = send(`${prefix}${path}`, {
          method: "GET", headers: { authorization: `Bearer ${token}` },
          signal: controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
        }).then((received) => {
          if (controller.signal.aborted) void received.body?.cancel().catch(() => {});
          return received;
        });
        response = await Promise.race([pending, expired]);
        if (overdue()) return undefined;
      } catch { return undefined; }

      if (!acceptedStatuses.includes(response.status)) return undefined;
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
            if (bytes > maxBytes) throw new Error();
            text += decoder.decode(chunk.value, { stream: true });
          }
          return text + decoder.decode();
        };
        const text = await Promise.race([read(), expired]);
        if (overdue()) throw new Error();
        value = JSON.parse(text);
      } catch { return undefined; }
      return { status: response.status, body: value };
    } finally {
      clearTimeout(timer);
      if (reader) void reader.cancel().catch(() => {});
      else void response?.body?.cancel().catch(() => {});
      controller.abort();
    }
  };
}

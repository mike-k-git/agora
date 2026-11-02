import { z } from "zod";

const uuid = z.uuid().transform((value) => value.toLowerCase());
const target = z.strictObject({ motionId: uuid, unitId: uuid });
const castInput = target.extend({ choice: z.enum(["yes", "no"]), token: z.string().min(1) });
const withdrawInput = target.extend({ token: z.string().min(1) });
const hex = z.string().length(64).regex(/^[0-9a-f]{64}$/u);
const receiptBody = z.strictObject({
  motion_id: z.uuid(), unit_id: z.uuid(), choice: z.enum(["yes", "no"]), salt: hex, leaf_hash: hex,
});
const detailBody = z.strictObject({ detail: z.string() });

export type BallotReceipt = z.infer<typeof receiptBody>;
export type VmsBallotResult =
  | { kind: "success"; operation: "cast"; status: 200 | 201; receipt: BallotReceipt }
  | { kind: "success"; operation: "withdraw"; status: 204 }
  | { kind: "fresh-token"; errorCode: "invalid_token" }
  | { kind: "retry" | "rejected" | "operator" | "unknown"; errorCode: string };

export interface VmsBallotClient {
  readonly requestTimeoutMs: number;
  cast(input: { motionId: string; unitId: string; choice: "yes" | "no"; token: string }): Promise<VmsBallotResult>;
  withdraw(input: { motionId: string; unitId: string; token: string }): Promise<VmsBallotResult>;
}

export class InvalidBallotRequestError extends Error {
  constructor() { super("Invalid ballot request"); this.name = "InvalidBallotRequestError"; }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new InvalidBallotRequestError();
  return result.data;
}

// Internal parser shared with the inactive action wrapper. Browser validation,
// authentication and HTTP error mapping are a separate, unregistered boundary.
export function parseBallotAction(input: unknown) {
  return parse(z.discriminatedUnion("operation", [
    target.extend({ userId: uuid, operation: z.literal("cast"), choice: z.enum(["yes", "no"]) }),
    target.extend({ userId: uuid, operation: z.literal("withdraw") }),
  ]), input);
}

// One send only. No persistence, logging, authorization, token refresh or retry.
export function createVmsBallotClient({ baseUrl, requestTimeoutMs, fetch: send = fetch }: {
  baseUrl: string; requestTimeoutMs: number; fetch?: typeof fetch;
}): VmsBallotClient {
  let base: URL;
  try { base = new URL(baseUrl); } catch { throw new Error("Invalid VMS base URL"); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid VMS base URL");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 2_147_483_647) {
    throw new Error("Invalid VMS ballot timeout");
  }
  const prefix = base.href.replace(/\/+$/u, "");

  async function request(operation: "cast" | "withdraw", input: z.infer<typeof castInput> | z.infer<typeof withdrawInput>): Promise<VmsBallotResult> {
    const controller = new AbortController();
    const expired = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("Ballot HTTP deadline")), { once: true });
    });
    // A transport may throw synchronously before a race attaches its handler.
    void expired.catch(() => {});
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      try {
        const pending = send(`${prefix}/motions/${input.motionId}/ballots${operation === "withdraw" ? `/${input.unitId}` : ""}`, {
          method: operation === "cast" ? "POST" : "DELETE",
          headers: { authorization: `Bearer ${input.token}`, ...(operation === "cast" ? { "content-type": "application/json" } : {}) },
          ...(operation === "cast" && "choice" in input ? { body: JSON.stringify({ unit_id: input.unitId, choice: input.choice }) } : {}),
          signal: controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
        }).then((received) => {
          if (controller.signal.aborted) void received.body?.cancel().catch(() => {});
          return received;
        });
        response = await Promise.race([pending, expired]);
      } catch {
        // Once fetch was entered, rejection/timeout is not proof of no write.
        return { kind: "unknown", errorCode: "ballot_transport_failure" };
      }

      const status = response.status;
      // A server error can follow a committed ballot (lost acknowledgement or
      // post-commit refresh). Only the documented lock 503 proves no write.
      if (status >= 500 && status <= 599 && status !== 503) {
        return { kind: "unknown", errorCode: `http_${status}` };
      }
      if ([403, 404, 422].includes(status)) {
        return { kind: "operator", errorCode: `http_${status}` };
      }
      if (![200, 201, 204, 401, 409, 503].includes(status)) {
        return { kind: status >= 200 && status < 300 ? "unknown" : "operator", errorCode: "unexpected_ballot_status" };
      }

      let text: string;
      let responseBytes = 0;
      try {
        // Bound both headers and body, even with a transport that ignores abort.
        // Receipt/error bodies are tiny; never buffer an unbounded upstream dump.
        const body = response.body;
        reader = body?.getReader();
        const read = async () => {
          const decoder = new TextDecoder("utf-8", { fatal: true });
          let result = "";
          while (reader) {
            const chunk = await reader.read();
            if (chunk.done) break;
            responseBytes += chunk.value.byteLength;
            if (responseBytes > 16_384) throw new Error("Ballot response limit");
            result += decoder.decode(chunk.value, { stream: true });
          }
          return result + decoder.decode();
        };
        text = await Promise.race([read(), expired]);
      } catch {
        return { kind: "unknown", errorCode: "ballot_response_transport_failure" };
      }
      const invalid = (): VmsBallotResult => ({
        kind: status >= 200 && status < 300 || status === 503 ? "unknown" : "operator", errorCode: "invalid_ballot_response",
      });
      if (operation === "withdraw" && status === 204) {
        return responseBytes === 0 ? { kind: "success", operation, status } : invalid();
      }
      let value: unknown;
      try { value = JSON.parse(text); } catch { return invalid(); }
      if (operation === "cast" && (status === 200 || status === 201)) {
        const receipt = receiptBody.safeParse(value);
        if (!receipt.success || !("choice" in input) || receipt.data.motion_id !== input.motionId
          || receipt.data.unit_id !== input.unitId || receipt.data.choice !== input.choice) return invalid();
        return { kind: "success", operation, status, receipt: receipt.data };
      }
      const detail = detailBody.safeParse(value);
      if (!detail.success) return invalid();
      if (status === 401) {
        if (detail.data.detail === "invalid_token") return { kind: "fresh-token", errorCode: "invalid_token" };
        if (detail.data.detail === "Unauthorized") return { kind: "operator", errorCode: "http_401" };
      }
      if (status === 409 && detail.data.detail === "motion is not open") return { kind: "rejected", errorCode: "motion_not_open" };
      if (status === 503 && detail.data.detail === "lock is not available") return { kind: "retry", errorCode: "lock_unavailable" };
      return invalid();
    } finally {
      clearTimeout(timer);
      // Do not let an uncooperative cancellation extend the response deadline.
      if (reader) void reader.cancel().catch(() => {});
      else void response?.body?.cancel().catch(() => {});
      controller.abort();
    }
  }
  return {
    requestTimeoutMs,
    cast: (input) => request("cast", parse(castInput, input)),
    withdraw: (input) => request("withdraw", parse(withdrawInput, input)),
  };
}

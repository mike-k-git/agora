import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { createVmsBallotClient, InvalidBallotRequestError } from "../../src/modules/motions/vms-ballot-client";

const root = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const canonical = z.strictObject({ unit_id: z.uuid(), choice: z.enum(["yes", "no"]) })
  .parse(json(resolve(root, "motions-ballots-cast/request.json")));
const motionId = z.object({ id: z.uuid() }).parse(json(resolve(root, "motions-open/request.json"))).id;
const input = { motionId, unitId: canonical.unit_id, choice: canonical.choice, token: "synthetic-user-capability" };
const receipt = { motion_id: motionId, unit_id: input.unitId, choice: input.choice, salt: "ab".repeat(32), leaf_hash: "cd".repeat(32) };
const caseSchema = z.strictObject({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.strictObject({
    method: z.enum(["POST", "DELETE"]), path: z.string(),
    auth: z.enum(["user", "none", "user-unknown-key", "user-not-on-roster"]),
    body: z.record(z.string(), z.unknown()).optional(),
  }),
  response: z.strictObject({ status: z.number().int(), body: z.record(z.string(), z.unknown()).nullable() }),
  core: z.enum(["success", "fresh-token", "retry", "rejected", "operator"]),
});
const cases = ["motions-ballots-cast", "motions-ballots-withdraw"].flatMap((operation) =>
  readdirSync(resolve(root, operation)).filter((name) => /^[1-5][0-9][0-9]-.*\.json$/u.test(name)).sort().map((name) => {
    const fixture = caseSchema.parse(json(resolve(root, operation, name)));
    assert.equal(fixture.case, name.slice(0, -5));
    assert.equal(Number(name.slice(0, 3)), fixture.response.status);
    return { operation, fixture };
  }));
assert.equal(cases.filter((c) => c.operation === "motions-ballots-cast").length, 12);
assert.equal(cases.filter((c) => c.operation === "motions-ballots-withdraw").length, 10);

function client(send: typeof fetch, requestTimeoutMs = 1_000) {
  return createVmsBallotClient({ baseUrl: "http://vms:8000/", requestTimeoutMs, fetch: send });
}

for (const { operation, fixture } of cases) {
  test(`Core consumes shared ${operation}/${fixture.case}`, async () => {
    let calls = 0;
    const cast = operation === "motions-ballots-cast";
    const unitId = cast ? (typeof fixture.request.body?.unit_id === "string" ? fixture.request.body.unit_id : input.unitId)
      : fixture.request.path.split("/").at(-1)!;
    const sender = client(async (url, init) => {
      calls += 1;
      assert.equal(String(url), `http://vms:8000${fixture.request.path}`);
      assert.equal(init?.method, fixture.request.method);
      assert.equal(init?.redirect, "error"); assert.equal(init?.credentials, "omit"); assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${input.token}`);
      if (cast) {
        assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
        assert.deepEqual(JSON.parse(String(init?.body)), { unit_id: unitId, choice: input.choice });
      } else {
        assert.equal(Object.hasOwn(init!, "body"), false);
        assert.equal(new Headers(init?.headers).has("content-type"), false);
        assert.equal(Object.hasOwn(fixture.request, "body"), false);
      }
      // Auth/body-invalid cases describe provider setup. As with OPEN tests,
      // Core sends valid input/credentials and classifies the literal error.
      let body = fixture.response.body;
      if (cast && fixture.core === "success") {
        assert.ok(body);
        for (const field of ["salt", "leaf_hash"] as const) {
          const pattern = z.strictObject({ $match: z.string() }).parse(body[field]);
          assert.equal(new RegExp(pattern.$match, "u").exec(receipt[field])?.[0], receipt[field]);
        }
        body = { ...body, salt: receipt.salt, leaf_hash: receipt.leaf_hash };
      }
      return new Response(body === null ? null : JSON.stringify(body), { status: fixture.response.status });
    });
    const result = cast ? await sender.cast({ ...input, unitId }) : await sender.withdraw({ motionId, unitId, token: input.token });
    assert.equal(result.kind, fixture.core);
    if (result.kind === "success") {
      assert.equal(result.status, fixture.response.status);
      if (result.operation === "cast") assert.deepEqual(result.receipt, receipt);
      else assert.deepEqual(result, { kind: "success", operation: "withdraw", status: 204 });
    }
    assert.equal(calls, 1, "transport client never resends, even invalid_token");
  });
}

test("successful cast validates identity, choice, encodings and exact shape without confirming malformed success", async () => {
  const corrupt = [
    { ...receipt, motion_id: randomUUID() }, { ...receipt, unit_id: randomUUID() }, { ...receipt, choice: "no" },
    { ...receipt, salt: `0x${receipt.salt}` }, { ...receipt, leaf_hash: receipt.leaf_hash.toUpperCase() },
    { ...receipt, salt: `${receipt.salt}\n` }, { ...receipt, leaf_hash: receipt.leaf_hash.slice(1) },
    { ...receipt, voter: "SECRET_PROVIDER_VALUE" }, { ...receipt, choice: "abstain" }, {}, null,
  ];
  for (const status of [200, 201]) for (const body of corrupt) {
    const result = await client(async () => Response.json(body, { status })).cast(input);
    assert.deepEqual(result, { kind: "unknown", errorCode: "invalid_ballot_response" });
    assert.ok(!JSON.stringify(result).includes("SECRET_PROVIDER_VALUE"));
  }
  assert.equal((await client(async () => new Response("not-json", { status: 201 })).cast(input)).kind, "unknown");
});

test("withdraw 204 requires zero bytes; wrong success statuses are not confirmations", async () => {
  const withdrawal = { motionId, unitId: input.unitId, token: input.token };
  for (const body of ["{}", " ", "\uFEFF"]) {
    const response = new Response(body, { status: 200 });
    Object.defineProperty(response, "status", { value: 204 });
    assert.equal((await client(async () => response).withdraw(withdrawal)).kind, "unknown");
  }
  for (const status of [200, 201, 202]) {
    assert.equal((await client(async () => Response.json(receipt, { status })).withdraw(withdrawal)).kind, "unknown");
  }
  assert.equal((await client(async () => new Response(null, { status: 204 })).cast(input)).kind, "unknown");
});

test("unexpected/malformed refusals, every server error and raw provider details never authorize a retry", async () => {
  for (const status of [400, 401, 403, 404, 409, 422, 429]) {
    const result = await client(async () => Response.json({ detail: "SECRET_PROVIDER_VALUE" }, { status })).cast(input);
    assert.equal(result.kind, "operator");
    assert.ok(!JSON.stringify(result).includes("SECRET_PROVIDER_VALUE"));
  }
  for (const status of [401, 409]) {
    assert.equal((await client(async () => new Response("not-json", { status })).cast(input)).kind, "operator");
  }
  assert.equal((await client(async () => Response.json({ detail: "invalid_token", extra: true }, { status: 401 })).cast(input)).kind, "operator");
});

test("cast and withdraw server errors stay unknown unless 503 is the exact documented lock refusal", async () => {
  for (const operation of ["cast", "withdraw"] as const) {
    for (const status of [500, 502, 503, 504, 599]) {
      for (const body of ["not-json SECRET_PROVIDER_VALUE", "", "null", "[]", "{}",
        JSON.stringify({ detail: "SECRET_PROVIDER_VALUE" }),
        JSON.stringify({ detail: "lock is not available", extra: true }),
        JSON.stringify({ detail: "lock is not available" })]) {
        let calls = 0;
        const sender = client(async () => { calls += 1; return new Response(body, { status }); });
        const result = operation === "cast" ? await sender.cast(input)
          : await sender.withdraw({ motionId, unitId: input.unitId, token: input.token });
        const lock = status === 503 && body === JSON.stringify({ detail: "lock is not available" });
        assert.deepEqual(result, lock ? { kind: "retry", errorCode: "lock_unavailable" }
          : { kind: "unknown", errorCode: status === 503 ? "invalid_ballot_response" : `http_${status}` });
        assert.equal(calls, 1);
        assert.ok(!JSON.stringify(result).includes("SECRET_PROVIDER_VALUE"));
      }
    }
    for (const body of [new ReadableStream<Uint8Array>({ start(c) { c.error(new Error("SECRET_BODY")); } }), "x".repeat(16_385)]) {
      const sender = client(async () => new Response(body, { status: 503 }));
      const result = operation === "cast" ? await sender.cast(input)
        : await sender.withdraw({ motionId, unitId: input.unitId, token: input.token });
      assert.equal(result.kind, "unknown");
    }
  }
});

test("transport/body failures and oversized successful replies stay unknown without exposing errors", async () => {
  let calls = 0;
  const sender = client(async () => { calls += 1; throw new Error("SECRET_TRANSPORT_VALUE"); });
  assert.deepEqual(await sender.cast(input), { kind: "unknown", errorCode: "ballot_transport_failure" });
  assert.equal(calls, 1);
  assert.deepEqual(await client(() => { throw new Error("SECRET_SYNC_TRANSPORT_VALUE"); }).cast(input),
    { kind: "unknown", errorCode: "ballot_transport_failure" });
  const broken = () => new Response(new ReadableStream({ start(controller) { controller.error(new Error("SECRET_BODY_VALUE")); } }), { status: 201 });
  assert.deepEqual(await client(async () => broken()).cast(input), { kind: "unknown", errorCode: "ballot_response_transport_failure" });
  assert.equal((await client(async () => new Response("x".repeat(16_385), { status: 201 })).cast(input)).kind, "unknown");
});

for (const operation of ["cast", "withdraw"] as const) {
  test(`${operation} times out once on stalled headers or body`, async () => {
    const act = (sender: ReturnType<typeof client>) => operation === "cast"
      ? sender.cast(input)
      : sender.withdraw({ motionId, unitId: input.unitId, token: input.token });

    let headerSends = 0;
    const stalledHeaders = client(async () => {
      headerSends += 1;
      return new Promise<Response>(() => {});
    }, 20);
    assert.deepEqual(await act(stalledHeaders), { kind: "unknown", errorCode: "ballot_transport_failure" });
    assert.equal(headerSends, 1);

    let bodySends = 0;
    let cancelled = false;
    const stalledBody = client(async () => {
      bodySends += 1;
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 201 });
    }, 20);
    assert.deepEqual(await act(stalledBody), { kind: "unknown", errorCode: "ballot_response_transport_failure" });
    assert.equal(bodySends, 1);
    assert.ok(cancelled);
  });
}

test("deadline cancels a response that arrives after the request expires", async () => {
  let release!: (response: Response) => void;
  const late = client(async () => new Promise<Response>((resolve) => { release = resolve; }), 20).cast(input);
  assert.equal((await late).kind, "unknown");
  let lateCancelled = false;
  release(new Response(new ReadableStream({ cancel() { lateCancelled = true; } })));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(lateCancelled);
});

async function withServer(handler: RequestListener, callback: (url: string) => Promise<void>) {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try { await callback(`http://127.0.0.1:${address.port}`); }
  finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test("real HTTP disconnects and redirects do not replay cast or withdrawal", async () => {
  for (const mode of ["disconnect", "redirect"] as const) {
    let requests = 0;
    await withServer((_request, response) => {
      requests += 1;
      if (mode === "disconnect") response.destroy();
      if (mode === "redirect") { response.writeHead(307, { location: "/must-not-follow" }); response.end(); }
    }, async (baseUrl) => {
      // Deadline behavior is covered above with controlled transports. Give
      // this loopback test time to reach the server on a busy runner.
      const sender = createVmsBallotClient({ baseUrl, requestTimeoutMs: 5_000 });
      assert.equal((await sender.cast(input)).kind, "unknown");
      assert.equal((await sender.withdraw({ motionId, unitId: input.unitId, token: input.token })).kind, "unknown");
    });
    assert.equal(requests, 2, "no redirect following or hidden action retry");
  }
});

test("invalid local inputs/configuration fail before sending and redact supplied values", async () => {
  let sends = 0;
  const sender = client(async () => { sends += 1; throw new Error("must not send"); });
  for (const bad of [{ ...input, unitId: "SECRET_INPUT" }, { ...input, choice: "abstain" }, { ...input, token: "" }, { ...input, extra: "SECRET_INPUT" }]) {
    assert.throws(() => sender.cast(bad as typeof input), (error) => error instanceof InvalidBallotRequestError && !error.message.includes("SECRET_INPUT"));
  }
  assert.equal(sends, 0);
  for (const requestTimeoutMs of [0, -1, 0.5, NaN, 2_147_483_648]) assert.throws(() => createVmsBallotClient({ baseUrl: "http://vms", requestTimeoutMs }));
  for (const baseUrl of ["SECRET_INVALID_URL", "ftp://vms", "http://user:secret@vms", "http://vms?token=secret", "http://vms#secret"]) {
    assert.throws(() => createVmsBallotClient({ baseUrl, requestTimeoutMs: 100 }), (error) =>
      error instanceof Error && error.message === "Invalid VMS base URL" && !JSON.stringify(error).includes("secret"));
  }
});

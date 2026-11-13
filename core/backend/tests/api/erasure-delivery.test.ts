import assert from "node:assert/strict";
import { createApplicationLifecycle } from "../../src/application-lifecycle";
import { generateKeyPairSync, randomUUID } from "node:crypto";

import { jwtVerify } from "jose";
import { test } from "node:test";

import {
  createErasureDeliveryService,
  type ErasureDeliveryLogger,
} from "../../src/modules/auth/erasure-delivery";
import type {
  AccountErasureDeliveryEvent,
  AccountErasureDeliveryRepository,
} from "../../src/modules/auth/erasure-delivery-repository";
import {
  createVmsErasureClient,
  type VmsErasureClient,
} from "../../src/modules/auth/vms-erasure-client";

const event: AccountErasureDeliveryEvent = {
  eventId: "8bea62a2-cc3f-4b5a-a24f-b5f69226583b",
  type: "core.account-erased.v1",
  schemaVersion: 1,
  subjectId: "6b773d03-0649-4309-8b49-6c99034d0d29",
  erasedAt: new Date("2026-08-11T10:00:00.000Z"),
  attemptCount: 2,
  leaseToken: randomUUID(),
  leaseExpiresAt: new Date("2026-08-11T10:01:00.000Z"),
};

function silentLogger(): ErasureDeliveryLogger {
  return { info: () => {}, error: () => {} };
}

function fakeRepository(
  events: AccountErasureDeliveryEvent[],
): AccountErasureDeliveryRepository & {
  calls: Array<{ method: string; args: unknown[] }>;
} {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const pending = [...events];
  return {
    calls,
    async claimPending(...args) {
      calls.push({ method: "claimPending", args });
      return pending.splice(0, args[0]);
    },
    async beginDispatch(...args) {
      calls.push({ method: "beginDispatch", args });
      return true;
    },
    async heartbeat() {
      return true;
    },
    async markDelivered(...args) {
      calls.push({ method: "markDelivered", args });
      return true;
    },
    async markDuplicate(...args) {
      calls.push({ method: "markDuplicate", args });
      return true;
    },
    async markBlocked(...args) {
      calls.push({ method: "markBlocked", args });
      return true;
    },
    async requeueTerminal(...args) {
      calls.push({ method: "requeueTerminal", args });
      return true;
    },
    async reschedule(...args) {
      calls.push({ method: "reschedule", args });
      return true;
    },
    async getStatusCounts() {
      calls.push({ method: "getStatusCounts", args: [] });
      return { pending: 1, delivered: 1, duplicate: 0, blocked: 0 };
    },
  };
}

test("delivery pass handles each event independently and backs off retries", async () => {
  const repository = fakeRepository([
    event,
    {
      ...event,
      eventId: "9bea62a2-cc3f-4b5a-a24f-b5f69226583b",
      attemptCount: 1,
    },
  ]);
  const results = [
    { kind: "delivered" as const },
    { kind: "retry" as const, errorCode: "transport_failure" },
  ];
  const service = createErasureDeliveryService({
    repository,
    client: {
      requestTimeoutMs: 15_000,
      deliver: async () => results.shift() ?? { kind: "delivered" as const },
    },
    logger: silentLogger(),
    intervalSeconds: 30,
    batchSize: 10,
    leaseSeconds: 120,
    maxBackoffSeconds: 3_600,
    enabled: true,
  });

  const summary = await service.runOnce();

  assert.deepEqual(summary, {
    claimed: 2,
    delivered: 1,
    duplicates: 0,
    blocked: 0,
    pending: 1,
    leaseLost: 0,
    statusCounts: { pending: 1, delivered: 1, duplicate: 0, blocked: 0 },
  });
  assert.deepEqual(repository.calls.filter((call) => call.method === "claimPending").map((call) => call.args), [[1, 120], [1, 120], [1, 120]]);
  assert.equal(repository.calls.find((call) => call.method === "beginDispatch")?.args[1], 85);
  assert.equal(repository.calls.find((call) => call.method === "markDelivered")?.args[0], event);
  assert.equal(repository.calls.find((call) => call.method === "reschedule")?.args[1], 30);
});

test("delivery blocks conflicts independently without reporting duplicates or logging payloads", async () => {
  const repository = fakeRepository([
    event,
    { ...event, eventId: "9bea62a2-cc3f-4b5a-a24f-b5f69226583b" },
  ]);
  const errors: object[] = [];
  const service = createErasureDeliveryService({
    repository,
    client: {
      requestTimeoutMs: 15_000,
      deliver: async (current) =>
        current.eventId === event.eventId
          ? { kind: "blocked" as const, errorCode: "http_409" }
          : { kind: "blocked" as const, errorCode: "http_422" },
    },
    logger: {
      info: () => {},
      error: (object) => errors.push(object),
    },
    intervalSeconds: 30,
    batchSize: 10,
    leaseSeconds: 120,
    maxBackoffSeconds: 3_600,
    enabled: true,
  });

  const summary = await service.runOnce();

  assert.equal(summary.duplicates, 0);
  assert.equal(summary.blocked, 2);
  assert.equal(repository.calls.some((call) => call.method === "markDuplicate"), false);
  assert.ok(repository.calls.some((call) => call.method === "markBlocked"));
  assert.deepEqual(errors, [
    { eventId: event.eventId, errorCode: "http_409" },
    {
      eventId: "9bea62a2-cc3f-4b5a-a24f-b5f69226583b",
      errorCode: "http_422",
    },
  ]);
  assert.equal(JSON.stringify(errors).includes(event.subjectId), false);
});

function serviceFor(
  repository: AccountErasureDeliveryRepository,
  client: Omit<VmsErasureClient, "requestTimeoutMs">,
  overrides: { enabled?: boolean; stopTimeoutMs?: number; leaseSeconds?: number } = {},
) {
  return createErasureDeliveryService({
    repository, client: { requestTimeoutMs: 15_000, ...client }, logger: silentLogger(), intervalSeconds: 30,
    batchSize: 10, leaseSeconds: 120, maxBackoffSeconds: 3_600, enabled: true, ...overrides,
  });
}

test("delivery never calls HTTP after losing dispatch ownership", async () => {
  const repository = fakeRepository([event]);
  repository.beginDispatch = async () => false;
  let calls = 0;
  const summary = await serviceFor(repository, { deliver: async () => {
    calls += 1; return { kind: "delivered" };
  } }).runOnce();
  assert.equal(calls, 0);
  assert.equal(summary.leaseLost, 1);
  assert.equal(summary.delivered, 0);
  assert.equal(repository.calls.some((call) => call.method === "markDelivered"), false);
});

test("a late unfenced acknowledgement is not counted as delivered", async () => {
  const repository = fakeRepository([event]);
  repository.markDelivered = async () => false;
  const summary = await serviceFor(repository, { deliver: async () => ({ kind: "delivered" }) }).runOnce();
  assert.equal(summary.delivered, 0);
  assert.equal(summary.leaseLost, 1);
});

test("local client failures block one event rather than blindly retrying it", async () => {
  const repository = fakeRepository([event]);
  const summary = await serviceFor(repository, { deliver: async () => { throw new Error("local signing failure"); } }).runOnce();
  assert.equal(summary.blocked, 1);
  assert.equal(summary.pending, 0);
  assert.equal(repository.calls.find((call) => call.method === "markBlocked")?.args[1], "delivery_failure");
  assert.equal(repository.calls.some((call) => call.method === "reschedule"), false);
});

test("a sequential worker does not pre-lease work while its first request is running", async () => {
  const repository = fakeRepository([event, { ...event, eventId: randomUUID(), leaseToken: randomUUID() }]);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const pass = serviceFor(repository, { deliver: async () => {
    started.resolve(); await release.promise; return { kind: "delivered" };
  } }).runOnce();
  await started.promise;
  assert.equal(repository.calls.filter((call) => call.method === "claimPending").length, 1);
  release.resolve();
  const summary = await pass;
  assert.equal(summary.delivered, 2);
  const methods = repository.calls.map((call) => call.method);
  assert.ok(methods.indexOf("markDelivered") < methods.indexOf("claimPending", 1));
});

test("VMS client signs the Core erasure contract and maps responses", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const privateKeyBase64 = Buffer.from(
    privateKey.export({ format: "pem", type: "pkcs8" }),
  ).toString("base64");
  let request: { url: string; init: RequestInit } | undefined;

  const client = createVmsErasureClient({
    baseUrl: "http://vms:8000/",
    privateKeyBase64,
    issuer: "core",
    requestTimeoutMs: 5_000,
    now: () => new Date("2026-08-11T10:00:00.000Z"),
    fetch: async (url, init) => {
      request = { url: String(url), init: init ?? {} };
      return new Response(null, { status: 204 });
    },
  });

  const result = await client.deliver(event);
  assert.deepEqual(result, { kind: "delivered" });
  assert.equal(
    request?.url,
    "http://vms:8000/internal/v1/account-erasures/8bea62a2-cc3f-4b5a-a24f-b5f69226583b",
  );
  assert.equal(request?.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(request?.init.body)), {
    type: "core.account-erased.v1",
    schemaVersion: 1,
    subjectId: event.subjectId,
    erasedAt: "2026-08-11T10:00:00.000Z",
  });

  const token = String(
    (request?.init.headers as Record<string, string>).authorization,
  ).slice(7);
  const verified = await jwtVerify(token, publicKey, {
    algorithms: ["ES256"],
    issuer: "core",
    audience: "account-erasure",
    currentDate: new Date("2026-08-11T10:00:00.000Z"),
  });
  assert.equal(verified.protectedHeader.typ, "voting-erasure+jwt");
  assert.equal(verified.payload.sub, "core");
});

test("manual erasure passes are single-flight and shutdown stops new claims", async () => {
  const repository = fakeRepository([event, { ...event, eventId: randomUUID(), leaseToken: randomUUID() }]);
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const service = serviceFor(repository, { deliver: async () => {
    started.resolve(); await release.promise; return { kind: "delivered" };
  } }, { stopTimeoutMs: 10 });
  const first = service.runOnce(), second = service.runOnce();
  assert.equal(first, second);
  await started.promise;
  await service.stop();
  release.resolve();
  assert.equal((await first).delivered, 1);
  assert.equal(repository.calls.filter((call) => call.method === "claimPending").length, 1);
  assert.equal((await service.runOnce()).claimed, 0);
});

test("disabled erasure delivery does not claim even through runOnce", async () => {
  const repository = fakeRepository([event]);
  const service = serviceFor(repository, { deliver: async () => { throw new Error("must not send"); } }, { enabled: false });
  service.start();
  assert.equal((await service.runOnce()).claimed, 0);
  assert.deepEqual(repository.calls, []);
  await service.stop();
});

test("erasure service rejects a lease that cannot cover HTTP plus completion", () => {
  assert.throws(() => serviceFor(fakeRepository([]), { deliver: async () => ({ kind: "delivered" }) }, { leaseSeconds: 85 }));
});

test("real-client signing failure blocks the event without being a transport retry", async () => {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  let sent = 0;
  const client = createVmsErasureClient({
    baseUrl: "http://vms:8000", issuer: "core", requestTimeoutMs: 15_000,
    privateKeyBase64: Buffer.from(key.export({ format: "pem", type: "pkcs8" })).toString("base64"),
    now: () => new Date(NaN),
    fetch: async () => { sent += 1; return new Response(null, { status: 204 }); },
  });
  const repository = fakeRepository([event]);
  const summary = await serviceFor(repository, client).runOnce();
  assert.equal(sent, 0);
  assert.equal(summary.blocked, 1);
  assert.equal(summary.pending, 0);
  assert.equal(repository.calls.find((call) => call.method === "markBlocked")?.args[1], "erasure_signing_failure");
});

test("erasure drain retains late provider/database completion after the bounded stop wait", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const repository = fakeRepository([event]);
  const service = createErasureDeliveryService({
    repository,
    client: { requestTimeoutMs: 15_000, async deliver() { entered.resolve(); await release.promise; return { kind: "delivered" }; } },
    logger: silentLogger(), intervalSeconds: 3600, batchSize: 1,
    leaseSeconds: 120, maxBackoffSeconds: 3600, enabled: true, stopTimeoutMs: 5,
  });
  let drained = false;
  const pass = service.runOnce();
  await entered.promise;
  const draining = service.drain().then(() => { drained = true; });
  try {
    await service.stop();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(drained, false);
    release.resolve();
    await draining;
    await pass;
    assert.equal(drained, true);
    assert.equal(repository.calls.filter((call) => call.method === "markDelivered").length, 1);
    await service.runOnce();
    assert.equal(repository.calls.filter((call) => call.method === "claimPending").length, 1);
  } finally {
    release.resolve();
    await Promise.allSettled([pass, draining]);
  }
});


for (const failureStage of ["claimPending", "markDelivered", "getStatusCounts"] as const) {
  test(`application drains a failed erasure ${failureStage} before closing the pool, retaining the pass failure`, async () => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const failure = new Error("synthetic-private-database-error");
    const repository = fakeRepository([event]);
    repository[failureStage] = async () => { entered.resolve(); await release.promise; throw failure; };
    const logs: Array<{ fields: object; message: string }> = [];
    let sends = 0, disconnects = 0;
    const service = createErasureDeliveryService({
      repository, client: { requestTimeoutMs: 15_000, async deliver() { sends++; return { kind: "delivered" }; } },
      logger: { info() {}, error(fields, message) { logs.push({ fields, message }); } },
      intervalSeconds: 3600, batchSize: 1, leaseSeconds: 120, maxBackoffSeconds: 3600,
      enabled: true, stopTimeoutMs: 5,
    });
    const lifecycle = createApplicationLifecycle({
      http: { async listen() {}, async close() {} }, owners: [service],
      database: { async disconnect() { disconnects++; } },
      logger: { error(fields, message) { logs.push({ fields, message }); } },
    });
    await lifecycle.start();
    await entered.promise;
    const pass = service.runOnce(); // The actual timer-owned in-flight pass.
    const failureObserved = assert.rejects(pass, (error) => error === failure);
    const stopping = lifecycle.shutdown();
    try {
      await service.stop();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(disconnects, 0, "a bounded stop wait must not release the pool");
      release.resolve();
      await failureObserved;
      assert.equal(await stopping, "closed");
      assert.equal(disconnects, 1);
      assert.equal(sends, failureStage === "claimPending" ? 0 : 1);
      assert.deepEqual(logs.filter((entry) => entry.message === "Account erasure delivery pass failed"),
        [{ fields: { errorType: "Error" }, message: "Account erasure delivery pass failed" }]);
      assert.equal(logs.some((entry) => entry.message === "Core application lifecycle failed"), false);
      assert.equal(JSON.stringify(logs).includes(failure.message), false);
      assert.equal((await service.runOnce()).claimed, 0);
      assert.equal(await lifecycle.shutdown(), "closed");
      assert.equal(disconnects, 1);
    } finally {
      release.resolve();
      await Promise.allSettled([pass, failureObserved, stopping]);
    }
  });
}

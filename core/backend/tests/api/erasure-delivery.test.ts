import assert from "node:assert/strict";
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
      deliver: async () => results.shift() ?? { kind: "delivered" as const },
    },
    logger: silentLogger(),
    intervalSeconds: 30,
    batchSize: 10,
    leaseSeconds: 60,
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
  assert.deepEqual(repository.calls.filter((call) => call.method === "claimPending").map((call) => call.args), [[1, 60], [1, 60], [1, 60]]);
  assert.equal(repository.calls.find((call) => call.method === "markDelivered")?.args[0], event);
  assert.equal(repository.calls.find((call) => call.method === "reschedule")?.args[1], 30);
});

test("delivery maps duplicate and blocked outcomes without logging payloads", async () => {
  const repository = fakeRepository([
    event,
    { ...event, eventId: "9bea62a2-cc3f-4b5a-a24f-b5f69226583b" },
  ]);
  const errors: object[] = [];
  const service = createErasureDeliveryService({
    repository,
    client: {
      deliver: async (current) =>
        current.eventId === event.eventId
          ? { kind: "duplicate" as const }
          : { kind: "blocked" as const, errorCode: "http_422" },
    },
    logger: {
      info: () => {},
      error: (object) => errors.push(object),
    },
    intervalSeconds: 30,
    batchSize: 10,
    leaseSeconds: 60,
    maxBackoffSeconds: 3_600,
    enabled: true,
  });

  const summary = await service.runOnce();

  assert.equal(summary.duplicates, 1);
  assert.equal(summary.blocked, 1);
  assert.ok(repository.calls.some((call) => call.method === "markDuplicate"));
  assert.ok(repository.calls.some((call) => call.method === "markBlocked"));
  assert.deepEqual(errors, [
    {
      eventId: "9bea62a2-cc3f-4b5a-a24f-b5f69226583b",
      errorCode: "http_422",
    },
  ]);
  assert.equal(JSON.stringify(errors).includes(event.subjectId), false);
});

function serviceFor(repository: AccountErasureDeliveryRepository, client: VmsErasureClient) {
  return createErasureDeliveryService({
    repository, client, logger: silentLogger(), intervalSeconds: 30,
    batchSize: 10, leaseSeconds: 60, maxBackoffSeconds: 3_600, enabled: true,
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
  assert.equal(verified.protectedHeader.typ, "voting-service+jwt");
  assert.equal(verified.payload.sub, "core");
});

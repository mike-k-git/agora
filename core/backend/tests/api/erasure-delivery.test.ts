import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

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
import { createVmsErasureClient } from "../../src/modules/auth/vms-erasure-client";

const event: AccountErasureDeliveryEvent = {
  eventId: "8bea62a2-cc3f-4b5a-a24f-b5f69226583b",
  type: "core.account-erased.v1",
  schemaVersion: 1,
  subjectId: "6b773d03-0649-4309-8b49-6c99034d0d29",
  erasedAt: new Date("2026-08-11T10:00:00.000Z"),
  attemptCount: 2,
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
  return {
    calls,
    async claimPending(...args) {
      calls.push({ method: "claimPending", args });
      return events;
    },
    async markDelivered(...args) {
      calls.push({ method: "markDelivered", args });
    },
    async markDuplicate(...args) {
      calls.push({ method: "markDuplicate", args });
    },
    async markBlocked(...args) {
      calls.push({ method: "markBlocked", args });
    },
    async requeueTerminal(...args) {
      calls.push({ method: "requeueTerminal", args });
      return true;
    },
    async reschedule(...args) {
      calls.push({ method: "reschedule", args });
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
  const now = new Date("2026-08-11T10:00:00.000Z");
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
    now: () => now,
    enabled: true,
  });

  const summary = await service.runOnce();

  assert.deepEqual(summary, {
    claimed: 2,
    delivered: 1,
    duplicates: 0,
    blocked: 0,
    pending: 1,
    statusCounts: { pending: 1, delivered: 1, duplicate: 0, blocked: 0 },
  });
  assert.equal(repository.calls[1]?.method, "markDelivered");
  assert.equal(repository.calls[2]?.method, "reschedule");
  assert.equal(
    (repository.calls[2]?.args[1] as Date).toISOString(),
    "2026-08-11T10:00:30.000Z",
  );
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
  assert.equal(repository.calls[1]?.method, "markDuplicate");
  assert.equal(repository.calls[2]?.method, "markBlocked");
  assert.deepEqual(errors, [
    {
      eventId: "9bea62a2-cc3f-4b5a-a24f-b5f69226583b",
      errorCode: "http_422",
    },
  ]);
  assert.equal(JSON.stringify(errors).includes(event.subjectId), false);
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

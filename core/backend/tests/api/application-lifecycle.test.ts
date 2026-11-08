import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp, type BuildAppOptions } from "../../src/app";
import { request as httpRequest } from "node:http";
import { createApplicationLifecycle, type ApplicationBackgroundOwner } from "../../src/application-lifecycle";
import { createRefreshCleanupService } from "../../src/modules/auth/cleanup";
import type { AuthRepository } from "../../src/modules/auth/repository";

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const logger = { error() {} };
const owner = (changes: Partial<ApplicationBackgroundOwner> = {}): ApplicationBackgroundOwner => ({
  start() {}, async stop() {}, async drain() {}, ...changes,
});

test("application signals every owner and closes HTTP before awaiting actual drain; shutdown is shared", async () => {
  const events: string[] = [];
  const late = Promise.withResolvers<void>();
  const app = createApplicationLifecycle({
    http: { async listen() { events.push("listen"); }, async close() { events.push("http-close"); } },
    database: { async disconnect() { events.push("disconnect"); } }, logger,
    owners: [owner({ start() { events.push("start-a"); }, async stop() { events.push("stop-a"); return "timed-out"; }, drain() { return late.promise; } }),
      owner({ start() { events.push("start-b"); }, async stop() { events.push("stop-b"); } })],
  });
  const starting = app.start();
  assert.equal(app.start(), starting);
  await starting;
  const stopping = app.shutdown();
  assert.equal(app.shutdown(), stopping);
  assert.deepEqual(events.slice(-2), ["stop-a", "stop-b"]);
  await turn();
  assert.equal(events.includes("http-close"), true);
  assert.equal(events.includes("disconnect"), false);
  late.resolve();
  assert.equal(await stopping, "closed");
  await app.start();
  assert.deepEqual(events, ["listen", "start-a", "start-b", "stop-a", "stop-b", "http-close", "disconnect"]);
});

test("signal during pending listen closes eventual listener without starting any worker", async () => {
  const listening = Promise.withResolvers<void>();
  const events: string[] = [];
  const app = createApplicationLifecycle({
    http: { listen: () => listening.promise, async close() { events.push("close"); } },
    database: { async disconnect() { events.push("disconnect"); } }, logger,
    owners: [owner({ start() { events.push("start"); }, async stop() { events.push("stop"); } })],
  });
  const starting = app.start();
  await turn();
  const stopping = app.shutdown();
  await turn();
  assert.deepEqual(events, ["stop"]);
  listening.resolve();
  await starting;
  assert.equal(await stopping, "closed");
  assert.deepEqual(events, ["stop", "close", "disconnect"]);
});

for (const failure of ["listen", "worker-start"] as const) {
  test(`${failure} failure follows the same cleanup and drains partially started owners`, async () => {
    const events: string[] = [];
    const late = Promise.withResolvers<void>();
    const app = createApplicationLifecycle({
      http: { async listen() { if (failure === "listen") throw new Error("PRIVATE"); }, async close() { events.push("close"); } },
      database: { async disconnect() { events.push("disconnect"); } }, logger,
      owners: [owner({ start() { events.push("first-start"); }, async stop() { events.push("first-stop"); }, drain: () => late.promise }),
        owner({ start() { throw new Error("PRIVATE"); }, async stop() { events.push("second-stop"); } })],
    });
    const starting = app.start();
    const rejected = assert.rejects(starting, /^Error: Core application startup failed$/u);
    await turn();
    assert.ok(events.includes("first-stop") && events.includes("second-stop"));
    assert.equal(events.includes("disconnect"), false);
    late.resolve();
    await rejected;
    assert.equal(events.at(-1), "disconnect");
  });
}

for (const failure of ["stop", "drain", "incomplete", "http", "disconnect"] as const) {
  test(`${failure} failure stays incomplete, still signals peers, and never pretends safe pool closure`, async () => {
    let disconnects = 0, peerStops = 0;
    const app = createApplicationLifecycle({
      http: { async listen() {}, async close() { if (failure === "http") throw new Error(); } },
      database: { async disconnect() { disconnects++; if (failure === "disconnect") throw new Error(); } },
      logger: { error() { throw new Error("logger failure"); } },
      owners: [owner({ stop() { if (failure === "stop") throw new Error(); return Promise.resolve(); },
        async drain() { if (failure === "drain") throw new Error(); if (failure === "incomplete") return "incomplete"; } }),
        owner({ async stop() { peerStops++; } })],
    });
    await app.start();
    assert.equal(await app.shutdown(), "incomplete");
    assert.equal(await app.shutdown(), "incomplete");
    assert.equal(peerStops, 1);
    assert.equal(disconnects, failure === "disconnect" ? 1 : 0);
  });
}

test("real refresh cleanup retains late database work beyond stop timeout and admits no next page", async () => {
  const batch = Promise.withResolvers<Awaited<ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>>>();
  let calls = 0, disconnected = false;
  const cleanup = createRefreshCleanupService({
    repository: { deleteExpiredRefreshFamilies() { calls++; return batch.promise; } } as unknown as AuthRepository,
    intervalSeconds: 3600, batchSize: 1, enabled: true, logger: { info() {}, error() {} }, stopTimeoutMs: 5,
  });
  const app = createApplicationLifecycle({
    http: { async listen() {}, async close() {} }, owners: [cleanup], logger,
    database: { async disconnect() { disconnected = true; } },
  });
  await app.start();
  const stopping = app.shutdown();
  await cleanup.stop();
  await turn();
  assert.equal(disconnected, false);
  batch.resolve({ summary: { processedFamilies: 1, deletedFamilies: 1, deletedGenerations: 1, busyFamilies: 0, failedFamilies: 0 }, failures: [], lastFamilyId: "last" });
  assert.equal(await stopping, "closed");
  assert.equal(disconnected, true);
  assert.equal(calls, 1);
});

test("real HTTP request completes before the shared pool disconnects", { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let disconnected = false;
  const unused = new Proxy({}, { get() { return () => { throw new Error("Unexpected service call"); }; } });
  const http = buildApp({ auth: unused, organizations: unused, invitations: unused, memberships: unused, organizationRequests: unused,
    database: { async ping() {} }, logger: false } as BuildAppOptions);
  http.get("/held", async () => {
    entered.resolve();
    await release.promise;
    assert.equal(disconnected, false);
    return { ok: true };
  });
  let address = "";
  const app = createApplicationLifecycle({
    http: { async listen() { address = await http.listen({ host: "127.0.0.1", port: 0 }); }, close: () => http.close() },
    database: { async disconnect() { disconnected = true; } }, owners: [], logger,
  });
  await app.start();
  const request = fetch(`${address}/held`);
  try {
    await entered.promise;
    const stopping = app.shutdown();
    await turn();
    assert.equal(disconnected, false);
    release.resolve();
    const response = await request;
    assert.equal(response.headers.get("connection"), "close");
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(await stopping, "closed");
    assert.equal(disconnected, true);
  } finally {
    release.resolve();
    await request.catch(() => undefined);
    await app.shutdown();
  }
});

for (const stage of ["handler", "authentication"] as const) {
  test(`aborted HTTP socket retains ${stage} work until its database continuation finishes`, { timeout: 5000 }, async () => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let disconnected = false;
    const unused = new Proxy({}, { get() { return () => { throw new Error("Unexpected service call"); }; } });
    const http = buildApp({
      auth: { async verifyAccessToken() { return "synthetic-user"; }, async getCurrentUser() {
        entered.resolve(); await release.promise; assert.equal(disconnected, false); return null;
      } }, organizations: unused, invitations: unused, memberships: unused, organizationRequests: unused,
      database: { async ping() {} }, logger: false,
    } as unknown as BuildAppOptions);
    http.get("/held", async () => { entered.resolve(); await release.promise; assert.equal(disconnected, false); return { ok: true }; });
    let address = "";
    const app = createApplicationLifecycle({
      http: { async listen() { address = await http.listen({ host: "127.0.0.1", port: 0 }); }, close: () => http.close() },
      database: { async disconnect() { disconnected = true; } }, owners: [], logger,
    });
    await app.start();
    const request = httpRequest(`${address}${stage === "handler" ? "/held" : "/auth/me"}`, { headers: { authorization: "Bearer synthetic" } });
    request.on("error", () => {});
    request.end();
    try {
      await entered.promise;
      const closed = new Promise<void>((resolve) => request.once("close", resolve));
      request.destroy();
      await closed;
      const stopping = app.shutdown();
      await turn();
      assert.equal(disconnected, false);
      release.resolve();
      assert.equal(await stopping, "closed");
      assert.equal(disconnected, true);
    } finally {
      release.resolve(); request.destroy(); await app.shutdown();
    }
  });
}

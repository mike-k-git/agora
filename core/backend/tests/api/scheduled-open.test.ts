import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { InvalidFrozenRosterError, type ScheduledOpenRepository } from "../../src/modules/motions/repository";
import { createScheduledOpenService } from "../../src/modules/motions/scheduled-open";

function fixture(options: { enabled?: boolean; batchSize?: number; stopTimeoutMs?: number } = {}) {
  const ids = Array.from({ length: 3 }, () => randomUUID()).sort();
  const cursors: Array<string | undefined> = [], prepared: string[] = [], logs: object[] = [];
  const repository: ScheduledOpenRepository = {
    async listDueOpenCandidates(limit, after) {
      cursors.push(after);
      return ids.filter((id) => after === undefined || id > after).slice(0, limit);
    },
    async prepareScheduledOpen(id) { prepared.push(id); return "created"; },
  };
  const service = createScheduledOpenService({
    repository, enabled: true, batchSize: 2,
    logger: { info: (object) => logs.push(object), error: (object) => logs.push(object) }, ...options,
  });
  return { ids, cursors, prepared, logs, repository, service };
}

test("scheduled OPEN is disabled by default and never queries or prepares", async () => {
  const { repository, cursors, prepared } = fixture();
  const service = createScheduledOpenService({ repository, logger: { info() {}, error() {} } });
  service.start();
  assert.equal((await service.runOnce()).scanned, 0);
  await service.stop();
  assert.deepEqual(cursors, []); assert.deepEqual(prepared, []);
});

test("bounded scheduled passes advance keysets and retry failed records on the next sweep", async () => {
  const { service, repository, cursors, ids, logs } = fixture();
  repository.prepareScheduledOpen = async (id) => {
    if (id === ids[0]) throw new Error("private database payload");
    return "created";
  };
  assert.deepEqual(await service.runOnce(), { scanned: 2, created: 1, existing: 0, skipped: 0, failed: 1 });
  assert.equal((await service.runOnce()).created, 1);
  assert.equal((await service.runOnce()).failed, 1);
  assert.deepEqual(cursors, [undefined, ids[1], undefined]);
  assert.equal(JSON.stringify(logs).includes("private"), false);
  await service.stop();
});

test("scheduled preparation classifies failures and preserves independent outcomes", async () => {
  const { service, repository, ids, logs } = fixture({ batchSize: 3 });
  repository.prepareScheduledOpen = async (id) => {
    if (id === ids[0]) throw new UserLifecycleTimeoutError(new Error("secret"));
    if (id === ids[1]) throw new InvalidFrozenRosterError("secret");
    return "skipped";
  };
  const result = await service.runOnce();
  assert.equal(result.failed, 2); assert.equal(result.skipped, 1);
  assert.match(JSON.stringify(logs), /preparation_busy/u);
  assert.match(JSON.stringify(logs), /invalid_roster/u);
  assert.equal(JSON.stringify(logs).includes("secret"), false);
  await service.stop();
});

test("manual and timer callers are single-flight; start is idempotent", async () => {
  const { service, repository, cursors } = fixture();
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  repository.prepareScheduledOpen = async () => { started.resolve(); await release.promise; return "existing"; };
  service.start(); service.start();
  const first = service.runOnce(), second = service.runOnce();
  assert.equal(first, second);
  await started.promise;
  assert.equal(cursors.length, 1);
  release.resolve();
  assert.equal((await first).existing, 2);
  await service.stop();
});

test("stop bounds its wait and prevents remaining preparations and future passes", async () => {
  const { service, repository, prepared } = fixture({ stopTimeoutMs: 10 });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  repository.prepareScheduledOpen = async (id) => {
    prepared.push(id); started.resolve(); await release.promise; return "created";
  };
  const pending = service.runOnce();
  await started.promise;
  await service.stop();
  assert.equal((await service.runOnce()).scanned, 0);
  release.resolve();
  assert.equal((await pending).scanned, 1);
  assert.equal(prepared.length, 1);
});

test("discovery failures retain the cursor for the next attempt", async () => {
  const { service, repository, cursors } = fixture();
  const discover = repository.listDueOpenCandidates;
  repository.listDueOpenCandidates = async () => { throw new Error("private"); };
  await assert.rejects(service.runOnce());
  repository.listDueOpenCandidates = discover;
  assert.equal((await service.runOnce()).scanned, 2);
  assert.deepEqual(cursors, [undefined]);
  await service.stop();
});

test("scheduled OPEN validates bounded configuration", () => {
  for (const options of [{ batchSize: 0 }, { batchSize: 101 }, { stopTimeoutMs: 0 }]) {
    assert.throws(() => fixture(options), /capacity/u);
  }
});

import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { test } from "node:test";

import { createScheduledCloseService } from "../../src/modules/motions/scheduled-close";

const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
type Options = Parameters<typeof createScheduledCloseService>[0];
function fixture(overrides: Partial<Options> = {}) {
  const calls: string[] = [], logs: object[] = [];
  const repository: Options["repository"] = {
    async listDueCloseCandidates() { return ids.slice(0, 2); },
    async prepareScheduledClose(id) { calls.push(id); return { kind: "created", commandId: id }; },
  };
  const logger = { info: (fields: object) => logs.push(fields), error: (fields: object) => logs.push(fields) };
  const service = createScheduledCloseService({ repository, logger, enabled: true, pageSize: 2, stopTimeoutMs: 10, ...overrides });
  return { repository, logger, calls, logs, service };
}

test("scheduled close is disabled by default and has no timer/start API", async () => {
  const f = fixture({ enabled: undefined });
  f.repository.listDueCloseCandidates = async () => { throw new Error("must not discover"); };
  assert.equal((await f.service.runOnce()).scanned, 0);
  assert.equal("start" in f.service, false);
});

test("scheduled close rejects invalid capacity even while disabled", () => {
  for (const pageSize of [0, 101, 1.1, NaN]) assert.throws(() => fixture({ enabled: false, pageSize }));
  for (const stopTimeoutMs of [0, 300001, Infinity]) assert.throws(() => fixture({ stopTimeoutMs }));
});

test("scheduled close records only actual repository dispositions", async () => {
  const f = fixture({ pageSize: 4 });
  f.repository.listDueCloseCandidates = async () => ids;
  f.repository.prepareScheduledClose = async (id) => {
    switch (ids.indexOf(id)) {
      case 0: return { kind: "created", commandId: id };
      case 1: return { kind: "existing", commandId: id };
      case 2: return { kind: "not-ready" };
      default: return { kind: "operator-required", errorCode: "invalid_open_evidence" };
    }
  };
  assert.deepEqual(await f.service.runOnce(), { scanned: 4, created: 1, existing: 1, notReady: 1, operatorRequired: 1, failed: 0 });
});

test("scheduled close advances past exceptions/refusals and wraps after a complete short page", async () => {
  const f = fixture(), cursors: Array<string | undefined> = [];
  f.repository.listDueCloseCandidates = async (limit, after) => {
    assert.equal(limit, 2); cursors.push(after); return ids.filter((id) => after === undefined || id > after).slice(0, 2);
  };
  f.repository.prepareScheduledClose = async (id) => {
    f.calls.push(id);
    if (id === ids[0]) throw new Error("private SQL token user@example.test");
    return { kind: "not-ready" };
  };
  assert.equal((await f.service.runOnce()).failed, 1);
  assert.equal((await f.service.runOnce()).notReady, 2);
  assert.equal((await f.service.runOnce()).scanned, 0);
  assert.equal((await f.service.runOnce()).scanned, 2);
  assert.deepEqual(cursors, [undefined, ids[1], ids[3], undefined]);
  assert.deepEqual(f.calls.slice(0, 4), ids);
  assert.equal(JSON.stringify(f.logs).includes("private"), false);
  assert.equal(JSON.stringify(f.logs).includes("user@example.test"), false);
});

test("scheduled close validates the whole discovery page before the first writer", async () => {
  for (const rows of [[ids[1]!, ids[0]!], [ids[0]!, ids[0]!], [ids[0]!, "invalid"], ids]) {
    const f = fixture(); f.repository.listDueCloseCandidates = async () => rows;
    await assert.rejects(f.service.runOnce()); assert.deepEqual(f.calls, []);
  }
});

test("scheduled close captures targets and shares one promise with concurrent and reentrant calls", async () => {
  const f = fixture(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const page = ids.slice(0, 2); let reentrant: ReturnType<typeof f.service.runOnce> | undefined;
  f.repository.listDueCloseCandidates = async () => { reentrant = f.service.runOnce(); return page; };
  f.repository.prepareScheduledClose = async (id) => {
    f.calls.push(id);
    if (id === ids[0]) { entered.resolve(); await release.promise; }
    return { kind: "created", commandId: id };
  };
  const first = f.service.runOnce(); assert.equal(f.service.runOnce(), first);
  await entered.promise; assert.equal(reentrant, first); page[1] = ids[3]!;
  release.resolve(); assert.equal((await first).created, 2); assert.deepEqual(f.calls, ids.slice(0, 2));
});

test("scheduled close stop before the deferred pass prevents even discovery", async () => {
  const f = fixture(); let discovery = 0;
  f.repository.listDueCloseCandidates = async () => { discovery++; return []; };
  const run = f.service.runOnce(); assert.equal(await f.service.stop(), "drained");
  assert.equal((await run).scanned, 0); assert.equal(discovery, 0);
});

test("scheduled close bounded stop prevents later writers and never claims transaction cancellation", async () => {
  const f = fixture(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  f.repository.prepareScheduledClose = async (id) => { f.calls.push(id); entered.resolve(); await release.promise; return { kind: "created", commandId: id }; };
  const run = f.service.runOnce(); await entered.promise;
  assert.equal(await f.service.stop(), "timed-out"); assert.deepEqual(f.calls, [ids[0]]);
  assert.equal((await f.service.runOnce()).scanned, 0);
  release.resolve(); assert.equal((await run).created, 1); await turn(); assert.deepEqual(f.calls, [ids[0]]);
});

test("scheduled close logger exceptions cannot starve later candidates", async () => {
  const f = fixture(); f.logger.error = () => { throw new Error("logger failed"); }; f.logger.info = f.logger.error;
  f.repository.prepareScheduledClose = async (id) => {
    f.calls.push(id); if (id === ids[0]) throw new Error("database failed"); return { kind: "created", commandId: id };
  };
  const result = await f.service.runOnce(); assert.equal(result.failed, 1); assert.equal(result.created, 1);
});

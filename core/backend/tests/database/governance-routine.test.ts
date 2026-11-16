import { createApplicationLifecycle } from "../../src/application-lifecycle";
import { createDatabaseClient } from "../../src/database/prisma";
import { createScheduledResultService } from "../../src/modules/motions/scheduled-results";
import { fixture as verificationFixture } from "../helpers/decision-verifier-fixture";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";

import { jwtVerify } from "jose";
import { Pool } from "pg";

import { createBallotActionService } from "../../src/modules/motions/ballot-action";
import { createBallotAuthorizationRepository } from "../../src/modules/motions/ballot-authorization";
import { createScheduledCloseRepository } from "../../src/modules/motions/close-enqueue";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createGovernanceRoutine } from "../../src/modules/motions/governance-routine";
import { createOpenDeliveryService } from "../../src/modules/motions/open-delivery";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createScheduledCloseService } from "../../src/modules/motions/scheduled-close";
import { createScheduledOpenService } from "../../src/modules/motions/scheduled-open";
import { createSealDeliveryService } from "../../src/modules/motions/seal-delivery";
import { createSealDeliveryRepository } from "../../src/modules/motions/seal-delivery-repository";
import { createVmsBallotClient } from "../../src/modules/motions/vms-ballot-client";
import { createVmsOpenClient } from "../../src/modules/motions/vms-open-client";
import { createVmsSealClient } from "../../src/modules/motions/vms-seal-client";
import { createVmsUserTokenSigner } from "../../src/modules/motions/vms-user-token";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

const hash = "ab".repeat(32), salt = "cd".repeat(32), leaf = "ef".repeat(32);
const serviceKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const userKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const encoded = (key: typeof serviceKey.privateKey) => Buffer.from(key.export({ type: "pkcs8", format: "pem" })).toString("base64");

/** Consumer-only integration. Real DB/time/HTTP/signatures, but a synthetic
 * contract-shaped provider, not VMS/chain/browser acceptance. Historical short
 * windows are seeded BEFORE publication upgrade; no deadline guard is bypassed.
 */
async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>, late = false) {
  const f = await setup(late);
  try { await run(f); }
  finally {
    await Promise.all(f.routines.map((routine) => routine.drain()));
    await new Promise<void>((resolve, reject) => f.server.close((error) => error ? reject(error) : resolve()));
    await f.pool.end(); await f.database.disconnect();
  }
}
async function setup(late: boolean) {
  const motionId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), unitId = randomUUID();
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: "synthetic-hash" } });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic governance routine" } });
    await prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await prisma.membership.create({ data: { id: randomUUID(), organizationId, unitId, userId, type: "OWNER" } });
    await prisma.$executeRaw`
      INSERT INTO motions(id,organization_id,status,vote_type,passing_threshold,quorum_threshold,opens_at,closes_at)
      VALUES(${motionId}::uuid,${organizationId}::uuid,'PUBLISHED','OWNER_VOTING',0.5,0.5,
        clock_timestamp()-interval '1 hour',clock_timestamp()+interval '6 seconds')`;
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  const calls: string[] = [], logs: object[] = [], providerErrors: unknown[] = [];
  const logger = { info: (fields: object) => logs.push(fields), error: (fields: object) => logs.push(fields) };
  const expire = () => pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=$1)-clock_timestamp()))+0.02)", [motionId]);
  const server = createServer((req, res) => {
    void (async () => {
      assert.equal(req.method, "POST");
      const isBallot = req.url === `/motions/${motionId}/ballots`;
      const token = req.headers.authorization?.replace(/^Bearer /u, ""); assert.ok(token);
      const verified = await jwtVerify(token, isBallot ? userKey.publicKey : serviceKey.publicKey, {
        algorithms: ["ES256"], issuer: "core", audience: isBallot ? "cast-withdraw" : "open-seal", clockTolerance: isBallot ? 30 : 0,
      });
      assert.equal(verified.payload.sub, isBallot ? userId : "core");
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString();
      // Every actual HTTP operation must execute outside the motion/command locks.
      const lock = await pool.connect();
      try {
        await lock.query("BEGIN");
        await lock.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE NOWAIT", [motionId]);
        await lock.query("SELECT id FROM motion_commands WHERE motion_id=$1 FOR UPDATE NOWAIT", [motionId]);
      } finally { await lock.query("ROLLBACK"); lock.release(); }
      let response: object, status = 200;
      if (req.url === "/motions/open") {
        calls.push("open"); assert.ok(JSON.parse(body)); if (late) await expire(); response = { tx_hash: hash };
      } else if (isBallot) {
        calls.push("ballot"); assert.deepEqual(JSON.parse(body), { unit_id: unitId, choice: "yes" }); status = 201;
        response = { motion_id: motionId, unit_id: unitId, choice: "yes", salt, leaf_hash: leaf };
      } else {
        assert.equal(req.url, `/motions/${motionId}/seal`); assert.equal(body, ""); calls.push("seal");
        assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "SEAL_IN_PROGRESS");
        response = { tx_hash: hash };
      }
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(response));
    })().catch((error: unknown) => { providerErrors.push(error); res.writeHead(500); res.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const routines: ReturnType<typeof createGovernanceRoutine>[] = [];
  function build(options: { beforePrepareOpen?: () => Promise<void>; stopTimeoutMs?: number; prisma?: typeof database.prisma } = {}) {
    const prisma = options.prisma ?? database.prisma;
    const repository = createMotionsRepository(prisma);
    const preparation = options.beforePrepareOpen ? {
      ...repository,
      async prepareScheduledOpen(motionId: string) {
        await options.beforePrepareOpen!();
        return repository.prepareScheduledOpen(motionId);
      },
    } : repository;
    const routine = createGovernanceRoutine({ enabled: true, stopTimeoutMs: options.stopTimeoutMs ?? 1000, logger, services: {
      prepareOpen: createScheduledOpenService({ repository: preparation, enabled: true, logger, stopTimeoutMs: options.stopTimeoutMs ?? 1000 }),
      deliverOpen: createOpenDeliveryService({ repository: createMotionDeliveryRepository(prisma), enabled: true, logger,
        client: createVmsOpenClient({ baseUrl, privateKeyBase64: encoded(serviceKey.privateKey), requestTimeoutMs: 10_000 }) }),
      prepareClose: createScheduledCloseService({ repository: createScheduledCloseRepository(prisma), enabled: true, logger, pageSize: 10, stopTimeoutMs: 1000 }),
      deliverSeal: createSealDeliveryService({ repository: createSealDeliveryRepository(prisma, { retryGapSeconds: 1 }), enabled: true, logger,
        client: createVmsSealClient({ baseUrl, privateKeyBase64: encoded(serviceKey.privateKey), requestTimeoutMs: 2000 }),
        pageSize: 10, leaseSeconds: 120, minimumRemainingSeconds: 70, stopTimeoutMs: 1000 }),
      finalizeResults: createScheduledResultService(prisma, { enabled: false, pageSize: 10, stopTimeoutMs: 1000, logger, flow: { tally: { baseUrl, privateKeyBase64: encoded(serviceKey.privateKey), requestTimeoutMs: 2000 }, finalization: { verification: verificationFixture().options } } }),
    } });
    routines.push(routine); return routine;
  }
  const ballots = createBallotActionService({ client: createVmsBallotClient({ baseUrl, requestTimeoutMs: 2000 }),
    signer: createVmsUserTokenSigner({ privateKeyBase64: encoded(userKey.privateKey) }),
    authorize: createBallotAuthorizationRepository(database.prisma).authorize });
  return { database, pool, server, calls, logs, providerErrors, routines, build, ballots, expire, motionId, userId, unitId };
}

test("governance routine composes DB OPEN, authorized HTTP ballot, deadline refusal and durable SEAL without fabricating a result", async () => {
  await fixture(async (f) => {
    const routine = f.build(); await routine.runOnce(); assert.deepEqual(f.calls, ["open"]);
    const ballot = await f.ballots.act({ operation: "cast", userId: f.userId, motionId: f.motionId, unitId: f.unitId, choice: "yes" });
    assert.equal(ballot.kind, "success"); assert.deepEqual(f.calls, ["open", "ballot"]);
    await f.expire();
    const refused = await f.ballots.act({ operation: "cast", userId: f.userId, motionId: f.motionId, unitId: f.unitId, choice: "no" });
    assert.deepEqual(refused, { kind: "refused", errorCode: "deadline_reached" });
    const result = await routine.runOnce(); assert.equal(result.deliverSeal.kind, "completed");
    if (result.deliverSeal.kind === "completed") assert.equal(result.deliverSeal.summary.acknowledged, 1);
    assert.deepEqual(f.calls, ["open", "ballot", "seal"]); assert.deepEqual(f.providerErrors, []);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.motionId } })).status, "SEAL_IN_PROGRESS");
    const seal = await f.database.prisma.motionCommand.findFirstOrThrow({ where: { motionId: f.motionId, type: "SEAL" } });
    assert.equal(seal.status, "DELIVERED"); assert.equal(seal.providerTxHash, hash);
    await routine.stop(); await f.build().runOnce(); assert.deepEqual(f.calls, ["open", "ballot", "seal"], "restart must not reseal an acknowledged command");
    const logged = JSON.stringify(f.logs); for (const secret of [salt, leaf, "Bearer", "synthetic-hash"]) assert.equal(logged.includes(secret), false);
  });
});

test("governance routine late first OPEN retains operational evidence and never sends SEAL or returns a result", async () => {
  await fixture(async (f) => {
    await f.build().runOnce(); assert.deepEqual(f.calls, ["open"]); assert.deepEqual(f.providerErrors, []);
    const open = await f.database.prisma.motionCommand.findFirstOrThrow({ where: { motionId: f.motionId, type: "OPEN" } });
    assert.equal(open.providerTxHash, hash); assert.equal(open.firstConfirmationTimely, false);
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "SEAL" } }), 0);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.motionId } })).status, "PUBLISHED");
  }, true);
});

test("governance routine concurrent instances close and acknowledge only one durable SEAL", async () => {
  await fixture(async (f) => {
    const first = f.build(), second = f.build(); await first.runOnce(); await f.expire();
    await Promise.all([first.runOnce(), second.runOnce()]); assert.deepEqual(f.providerErrors, []);
    assert.equal(f.calls.filter((call) => call === "seal").length, 1);
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "SEAL" } }), 1);
    assert.equal(await f.database.prisma.motionStatusTransition.count({ where: { motionId: f.motionId, newStatus: "SEAL_IN_PROGRESS" } }), 1);
  });
});

test("governance routine earlier cancellation metadata suppresses close/SEAL without sending CANCEL", async () => {
  await fixture(async (f) => {
    const routine = f.build(); await routine.runOnce();
    await f.pool.query("UPDATE motions SET cancel_reason='Synthetic prior cancellation',cancelled_at=clock_timestamp(),cancelled_by_user_id=$2 WHERE id=$1", [f.motionId, f.userId]);
    await f.expire(); await routine.runOnce(); assert.deepEqual(f.calls, ["open"]);
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "SEAL" } }), 0);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.motionId } })).status, "OPEN");
  });
});


test("governance drain retains the pool for a real OPEN preparation committed after the stop timeout", async () => {
  await fixture(async (f) => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const routine = f.build({ stopTimeoutMs: 10, beforePrepareOpen: async () => {
      entered.resolve();
      await release.promise;
    } });
    const pass = routine.runOnce();
    await entered.promise;
    let poolReleaseAllowed = false;
    const draining = routine.drain().then(() => { poolReleaseAllowed = true; });
    try {
      assert.equal(await routine.stop(), "timed-out");
      assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId } }), 0);
      assert.equal(poolReleaseAllowed, false);
    } finally {
      release.resolve();
      await pass; // Failed assertions must still finish admitted work before fixture teardown.
    }
    const result = await pass;
    assert.equal(result.prepareOpen.kind, "completed");
    if (result.prepareOpen.kind === "completed") assert.equal(result.prepareOpen.summary.created, 1);
    await draining;
    assert.equal(poolReleaseAllowed, true);
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "OPEN" } }), 1);
    assert.deepEqual(f.calls, [], "stopping must prevent delivery after the late preparation commit");
  });
});


test("application lifecycle retains a real borrowed pool through a late governance commit", async () => {
  await fixture(async (f) => {
    // A distinct real Prisma pool can be disconnected by the application while
    // the fixture's inspector remains available to verify durable completion.
    const borrowed = createDatabaseClient(publicationDatabaseUrl(f.database));
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const routine = f.build({ prisma: borrowed.prisma, stopTimeoutMs: 5, beforePrepareOpen: async () => {
      entered.resolve(); await release.promise;
    } });
    let pass: ReturnType<typeof routine.runOnce> | undefined;
    let disconnected = false;
    const application = createApplicationLifecycle({
      http: { async listen() {}, async close() {} },
      database: { async disconnect() { await borrowed.disconnect(); disconnected = true; } },
      owners: [{ start() { pass = routine.runOnce(); }, stop: routine.stop, drain: routine.drain }],
      logger: { error() {} },
    });
    try {
      await application.start(); await entered.promise;
      const stopping = application.shutdown();
      assert.equal(await routine.stop(), "timed-out");
      assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId } }), 0);
      assert.equal(disconnected, false);
      release.resolve();
      assert.equal(await stopping, "closed");
      assert.equal(disconnected, true);
      const result = await pass!;
      assert.equal(result.prepareOpen.kind, "completed");
      if (result.prepareOpen.kind === "completed") assert.equal(result.prepareOpen.summary.created, 1);
      assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "OPEN" } }), 1);
      assert.deepEqual(f.calls, [], "stop must prevent delivery after the late commit");
    } finally {
      release.resolve();
      await pass;
      await application.shutdown();
      await borrowed.disconnect();
    }
  });
});

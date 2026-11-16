import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { test } from "node:test";
import { Pool } from "pg";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import type { PasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import { createMotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { createResultReceiptRepository } from "../../src/modules/motions/result-receipt-repository";
import { motionResultReceiptRoutes } from "../../src/modules/motions/result-receipt-routes";
import { createResultReceiptService } from "../../src/modules/motions/result-receipt-service";
import type { VmsReceiptRead } from "../../src/modules/motions/vms-receipt-client";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { receiptVector } from "../helpers/receipt-vector";

const vector = receiptVector();
const { receipt, anchored_tx, ...trusted } = vector;
const motionId = receipt.motion_id;
const unitId = receipt.unit_id;
const resultUrl = `/motions/${motionId}/result`;
const discoveryUrl = `/motions/${motionId}/receipt-units`;
const receiptUrl = `/motions/${motionId}/receipt/${unitId}`;
const statuses = { passed: "CLOSED_YES", failed: "CLOSED_NO", no_quorum: "CANCELLED_NO_QUORUM" } as const;

async function fixture(
  run: (f: {
    database: Awaited<ReturnType<typeof createPublicationTestDatabase>>;
    app: ReturnType<typeof buildMotionCatalogTestApp>;
    headers: (userId: string) => Promise<{ authorization: string }>;
    owner: string; coOwner: string; admin: string; newcomer: string; foreign: string;
    calls: () => number; logs: () => string;
    setProvider: (read: () => Promise<VmsReceiptRead>) => void;
  }) => Promise<void>,
  state: keyof typeof statuses | "SEAL_FAILED" | "CANCELLED_BY_ADMIN" | "legacy" = "passed",
  options: { profile?: typeof trusted; shortLock?: boolean; leadingZeros?: boolean } = {},
) {
  const [owner, coOwner, admin, newcomer, foreign, organizationId] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.createMany({ data: [owner, coOwner, admin, newcomer, foreign].map(id => ({
      id, email: `${id}@example.test`, passwordHash: "synthetic-password-hash",
    })) });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic B07" } });
    const legacyStatus = state === "legacy" ? "CLOSED_YES" : state in statuses ? "SEAL_IN_PROGRESS" : state;
    await prisma.$executeRaw`INSERT INTO motions(id,organization_id,created_by_user_id,status,passing_threshold,quorum_threshold)
      VALUES (${motionId}::uuid,${organizationId}::uuid,${owner}::uuid,${legacyStatus}::motion_status,0.5,0.5)`;
  });
  const authRepository = createAuthRepository(database.prisma);
  const tokens = createAccessTokenService(randomBytes(32));
  const auth = createAuthService({ repository: authRepository, accessTokens: tokens,
    passwords: {} as PasswordService, refreshCredentials: createRefreshCredentialService() });
  const chunks: string[] = [];
  const logger = { level: "info", stream: new Writable({ write(chunk, _, done) { chunks.push(String(chunk)); done(); } }) };
  const app = buildMotionCatalogTestApp(auth, createMotionCatalogRepository(database.prisma), { database, logger });
  let calls = 0;
  let provider = async (): Promise<VmsReceiptRead> => ({ kind: "receipt", receipt });
  const reads = createResultReceiptService({
    repository: createResultReceiptRepository(database.prisma, {
      lifecycleTimeouts: options.shortLock ? { lockTimeoutMs: 40, statementTimeoutMs: 150 } : undefined,
    }),
    trusted: options.profile ?? trusted,
    provider: { async read(target) {
      assert.deepEqual(target, { motionId, unitId });
      calls++;
      return provider();
    } },
  });
  app.register(motionResultReceiptRoutes, { auth, reads });
  try {
    await database.prisma.$transaction(async tx => {
      await tx.organizationAdmin.create({ data: { id: randomUUID(), userId: admin, organizationId } });
      await tx.motionRosterSnapshot.create({ data: { motionId, organizationId, passingThreshold: "0.5000",
        quorumThreshold: "0.5000", quorumBasis: "HEADCOUNT", frozenAt: new Date() } });
      for (const [id, weight] of [[unitId, "1.0000"], [randomUUID(), "2.5000"], [randomUUID(), "1.0000"]] as const) {
        await tx.unit.create({ data: { id, organizationId, number: id } });
        const unit = await tx.motionRosterUnit.create({ data: { id: randomUUID(), motionId, unitId: id, weight } });
        const actors = id === unitId ? [owner, coOwner] : [owner];
        await tx.motionRosterAuthorization.createMany({ data: actors.map(userId => ({
          id: randomUUID(), rosterUnitId: unit.id, userId,
        })) });
      }
      // New current tenure grants result visibility. Frozen owners have no
      // current tenure and still retain authority to read their unit receipt.
      await tx.membership.create({ data: { id: randomUUID(), userId: newcomer, organizationId, unitId, type: "OWNER" } });
      await tx.motionCommand.create({ data: { id: randomUUID(), motionId, type: "OPEN", createdAt: new Date() } });
      if (state in statuses) {
        const outcome = state as keyof typeof statuses;
        const seal = await tx.motionCommand.create({ data: { id: randomUUID(), motionId, type: "SEAL",
          status: "DELIVERED", createdAt: new Date(), completedAt: new Date(), providerTxHash: anchored_tx } });
        const retained = (value: string) => options.leadingZeros ? "00" + value : value;
        await tx.motionDecisionAggregate.create({ data: {
          motionId, sealCommandId: seal.id, outcome,
          tallyYes: retained(outcome === "passed" ? receipt.tally_yes : "0.0000"),
          tallyNo: retained(outcome === "passed" ? receipt.tally_no : outcome === "failed" ? "4.5000" : "0.0000"),
          quorumMet: outcome !== "no_quorum", leafCount: outcome === "no_quorum" ? 0n : 3n,
          sealedRoot: receipt.sealed_root, rosterRoot: receipt.roster_root, anchoredTx: anchored_tx,
          decisionDigest: receipt.signed_decision.primitive, signature: receipt.signed_decision.signature,
          preimageVersion: 1, passingThreshold: retained("0.5000"), quorumThreshold: retained("0.5000"), quorumBasis: "HEADCOUNT",
          sealedAt: "2026-10-29T10:00:00.000000Z", chainId: trusted.chain_id,
          contractAddress: trusted.contract, writerAddress: trusted.writer, blockTag: "latest",
          blockNumber: "0x2a", blockHash: "0x" + "11".repeat(32), blockTimestamp: "0x65000000", verifiedAt: new Date(),
        } });
        await tx.motion.update({ where: { id: motionId }, data: { status: statuses[outcome] } });
      }
    });
    await run({ database, app, headers: async id => ({ authorization: `Bearer ${await tokens.issue(id)}` }),
      owner, coOwner, admin, newcomer, foreign, calls: () => calls, logs: () => chunks.join(""),
      setProvider(read) { provider = read; } });
  } finally { try { await app.close(); } finally { await database.disconnect(); } }
}

test("B07 DB/HTTP: exact aggregate and receipt, separate live and frozen authority, private errors and logs", async () => {
  await fixture(async ({ app, headers, owner, coOwner, admin, newcomer, foreign, calls, logs, setProvider }) => {
    for (const id of [admin, newcomer]) {
      const result = await app.inject({ url: resultUrl, headers: await headers(id) });
      assert.equal(result.statusCode, 200, result.body);
      assert.deepEqual(result.json(), { motionId, status: "CLOSED_YES", outcome: "passed", tallyYes: "3.5000",
        tallyNo: "1.0000", passingThreshold: "0.5000", quorumBasis: "headcount", quorumThreshold: "0.5000",
        quorumMet: true, eligibleUnitCount: 3, eligibleWeight: "4.5000", ballotUnitCount: 3, anchor: { status: "withheld" } });
    }
    for (const id of [admin, newcomer, foreign]) {
      const refused = await app.inject({ url: receiptUrl, headers: await headers(id) });
      assert.equal(refused.statusCode, 403);
      assert.deepEqual(refused.json(), { outcome: "refused", errorCode: "access_refused" });
    }
    assert.equal(calls(), 0);
    const ownerHeaders = await headers(owner);
    assert.equal((await app.inject({ url: resultUrl, headers: ownerHeaders })).statusCode, 403);
    for (const id of [owner, coOwner]) {
      const downloaded = await app.inject({ url: receiptUrl, headers: await headers(id) });
      assert.equal(downloaded.statusCode, 200, downloaded.body);
      assert.deepEqual(downloaded.json(), vector);
      assert.equal(downloaded.headers["cache-control"], "private, no-store");
      assert.equal(downloaded.headers.vary, "Authorization");
    }
    assert.equal(calls(), 2);
    const bad = await app.inject({ url: receiptUrl + "?actor=" + admin, headers: ownerHeaders });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.headers["cache-control"], "private, no-store");
    assert.equal((await app.inject({ url: receiptUrl })).statusCode, 401);
    assert.equal((await app.inject({ url: receiptUrl, headers: { ...ownerHeaders, "content-length": "2" }, payload: "{}" })).statusCode, 400);
    assert.equal((await app.inject({ url: receiptUrl.replace(motionId, "bad-id"), headers: ownerHeaders })).statusCode, 400);
    assert.equal((await app.inject({ url: receiptUrl.replace(unitId, randomUUID()), headers: ownerHeaders })).statusCode, 403);
    assert.equal(calls(), 2);
    setProvider(async () => ({ kind: "missing" }));
    const missing = await app.inject({ url: receiptUrl, headers: ownerHeaders });
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(missing.json(), { outcome: "refused", errorCode: "no_receipt" });
    for (const change of [{ leaf_count: 2 }, { weight: "2.5000" }, { salt: "00".repeat(32) }, { unit_id: randomUUID() }]) {
      setProvider(async () => ({ kind: "receipt", receipt: { ...receipt, ...change } }));
      const unavailable = await app.inject({ url: receiptUrl, headers: ownerHeaders });
      assert.equal(unavailable.statusCode, 503);
      assert.deepEqual(unavailable.json(), { outcome: "operator", errorCode: "receipt_unavailable" });
    }
    for (const secret of [receipt.salt, receipt.signed_decision.signature, owner, unitId, ownerHeaders.authorization, '"choice"']) {
      assert.ok(!logs().includes(secret));
    }
  });
});

test("B07 DB/HTTP: discovery returns only the caller's frozen units without reading receipts", async () => {
  await fixture(async ({ database, app, headers, owner, coOwner, admin, newcomer, foreign, calls, logs }) => {
    const roster = await database.prisma.motionRosterUnit.findMany({
      where: { motionId }, orderBy: { unitId: "asc" }, select: { unitId: true },
    });
    for (const [actor, unitIds] of [
      [owner, roster.map((unit) => unit.unitId)], [coOwner, [unitId]], [admin, []], [newcomer, []],
    ] as const) {
      const response = await app.inject({ url: discoveryUrl, headers: await headers(actor) });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), { unitIds });
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.equal(response.headers.vary, "Authorization");
    }

    const unrelated = await app.inject({ url: discoveryUrl, headers: await headers(foreign) });
    const missing = await app.inject({ url: discoveryUrl.replace(motionId, randomUUID()), headers: await headers(owner) });
    for (const denied of [unrelated, missing]) {
      assert.equal(denied.statusCode, 403);
      assert.deepEqual(denied.json(), { outcome: "refused", errorCode: "access_refused" });
    }
    assert.equal((await app.inject({ url: discoveryUrl })).statusCode, 401);
    assert.equal((await app.inject({ url: discoveryUrl + "?unitId=" + unitId, headers: await headers(owner) })).statusCode, 400);
    assert.equal(calls(), 0);
    assert.ok(!logs().includes(unitId));
  });
});

for (const state of ["failed", "no_quorum", "SEAL_FAILED", "CANCELLED_BY_ADMIN", "legacy"] as const) {
  test(`B07 DB/HTTP: ${state} maps without exposing fabricated or pending totals`, async () => {
    await fixture(async ({ app, headers, admin, owner, calls }) => {
      const result = await app.inject({ url: resultUrl, headers: await headers(admin) });
      const expected = state === "legacy" ? 503 : state === "SEAL_FAILED" || state === "CANCELLED_BY_ADMIN" ? 409 : 200;
      assert.equal(result.statusCode, expected, result.body);
      const discovery = await app.inject({ url: discoveryUrl, headers: await headers(admin) });
      assert.equal(discovery.statusCode, expected, discovery.body);
      assert.deepEqual(discovery.json(), expected === 200 ? { unitIds: [] } : result.json());
      if (expected === 200) {
        assert.equal(result.json().outcome, state);
        assert.equal(result.json().ballotUnitCount, state === "no_quorum" ? 0 : 3);
      } else {
        const errorCode = state === "SEAL_FAILED" ? "result_pending" : state === "CANCELLED_BY_ADMIN" ? "no_result" : "result_unavailable";
        assert.deepEqual(result.json(), { outcome: expected === 503 ? "operator" : "refused", errorCode });
        const denied = await app.inject({ url: receiptUrl, headers: await headers(owner) });
        assert.equal(denied.statusCode, expected);
        assert.equal(denied.json().errorCode, expected === 503 ? "receipt_unavailable" : errorCode);
      }
      assert.equal(calls(), 0);
    }, state);
  });
}

test("B07 DB/HTTP: erasure completes while provider is stalled, then final recheck refuses the receipt", { timeout: 15_000 }, async () => {
  await fixture(async ({ database, app, headers, owner, calls, setProvider }) => {
    const entered = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<VmsReceiptRead>();
    setProvider(async () => { entered.resolve(); return answer.promise; });
    const request = app.inject({ url: receiptUrl, headers: await headers(owner) });
    try {
      await entered.promise;
      const erased = await createAuthRepository(database.prisma).eraseAccount({
        userId: owner, passwordHash: "synthetic-password-hash", eventId: randomUUID(),
      });
      assert.equal(typeof erased === "object" && erased.kind, "erased");
    } finally { answer.resolve({ kind: "receipt", receipt }); }
    const response = await request;
    assert.equal(response.statusCode, 401, response.body);
    assert.deepEqual(response.json(), { detail: "Not authenticated." });
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.equal(calls(), 1);
  });
});


test("B07 DB/HTTP: trusted profile drift fails before the provider is called", async () => {
  await fixture(async ({ app, headers, owner, calls }) => {
    const response = await app.inject({ url: receiptUrl, headers: await headers(owner) });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { outcome: "operator", errorCode: "receipt_unavailable" });
    assert.equal(calls(), 0);
  }, "passed", { profile: { ...trusted, writer: trusted.contract } });
});

test("B07 DB/HTTP: lifecycle contention returns a private failure while the lock is held", async () => {
  await fixture(async ({ database, app, headers, owner, calls }) => {
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM users WHERE id = $1::uuid FOR UPDATE", [owner]);
      const response = await app.inject({ url: receiptUrl, headers: await headers(owner) });
      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.json(), { outcome: "operator", errorCode: "receipt_unavailable" });
      assert.equal(response.headers.vary, "Authorization");
      assert.equal(calls(), 0);
    } finally {
      try { await blocker.query("ROLLBACK"); } finally { blocker.release(); await pool.end(); }
    }
  }, "passed", { shortLock: true });
});


test("B07 DB/HTTP: previously accepted leading zeros project canonically and bind to the same digest", async () => {
  await fixture(async ({ app, headers, admin, owner }) => {
    const result = await app.inject({ url: resultUrl, headers: await headers(admin) });
    assert.equal(result.statusCode, 200);
    assert.equal(result.json().tallyYes, "3.5000");
    assert.equal(result.json().passingThreshold, "0.5000");
    const downloaded = await app.inject({ url: receiptUrl, headers: await headers(owner) });
    assert.equal(downloaded.statusCode, 200);
    assert.deepEqual(downloaded.json(), vector);
  }, "passed", { leadingZeros: true });
});

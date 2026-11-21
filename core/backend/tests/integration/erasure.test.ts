import assert from "node:assert/strict";
import { createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { SignJWT } from "jose";
import { Pool } from "pg";

import { buildApp } from "../../src/app";
import { createDatabaseClient } from "../../src/database/prisma";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createErasureDeliveryService } from "../../src/modules/auth/erasure-delivery";
import { createAccountErasureDeliveryRepository } from "../../src/modules/auth/erasure-delivery-repository";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import { createVmsErasureClient } from "../../src/modules/auth/vms-erasure-client";
import { createInvitationTokenService } from "../../src/modules/invitations/invitation-token";
import { createInvitationsRepository } from "../../src/modules/invitations/repository";
import { createInvitationsService } from "../../src/modules/invitations/service";
import { createMembershipsRepository } from "../../src/modules/memberships/repository";
import { createMembershipsService } from "../../src/modules/memberships/service";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createOpenDeliveryService } from "../../src/modules/motions/open-delivery";
import { serializeMotionOpen } from "../../src/modules/motions/open-payload";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createVmsOpenClient } from "../../src/modules/motions/vms-open-client";
import { createOrganizationRequestsRepository } from "../../src/modules/organization-requests/repository";
import { createOrganizationRequestsService } from "../../src/modules/organization-requests/service";
import { createOrganizationsRepository } from "../../src/modules/organizations/repository";
import { createOrganizationsService } from "../../src/modules/organizations/service";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`The isolated erasure integration harness requires ${name}`);
  return value;
}

function testDatabase(name: string): string {
  const value = required(name);
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      !decodeURIComponent(url.pathname.slice(1)).endsWith("_test")) {
    throw new Error(`${name} must point to an isolated PostgreSQL database ending in _test`);
  }
  return value;
}

// This suite is intentionally outside both normal unit and database globs.
// Fail before opening connections rather than silently skipping missing setup.
if (process.env.ERASURE_INTEGRATION_ISOLATED !== "true") {
  throw new Error("Set ERASURE_INTEGRATION_ISOLATED=true only for disposable, dedicated test services");
}
const coreUrl = testDatabase("TEST_DATABASE_URL");
const vmsDatabaseUrl = testDatabase("VMS_INTEGRATION_DATABASE_URL");
if (coreUrl === vmsDatabaseUrl) throw new Error("Core and VMS require separate test databases");
const provider = new URL(required("VMS_INTEGRATION_URL"));
if (!["http:", "https:"].includes(provider.protocol) || provider.username || provider.password || provider.search || provider.hash) {
  throw new Error("VMS_INTEGRATION_URL must be an HTTP base URL without credentials, query or fragment");
}
const baseUrl = provider.href.replace(/\/+$/u, "");
const serviceKey = required("VMS_SERVICE_PRIVATE_KEY_BASE64");
const erasureKey = required("VMS_ERASURE_PRIVATE_KEY_BASE64");
const userKey = required("VMS_INTEGRATION_USER_PRIVATE_KEY_BASE64");
const logger = { info: () => {}, error: () => {} };

async function token(kind: "service" | "user", subject = "core"): Promise<string> {
  const issuedAt = Math.floor(Date.now() / 1_000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", typ: kind === "user" ? "voting-user+jwt" : "voting-service+jwt" })
    .setIssuer("core").setSubject(subject)
    .setAudience(kind === "user" ? "cast-withdraw" : "open-seal")
    .setIssuedAt(issuedAt).setExpirationTime(issuedAt + 240)
    .sign(createPrivateKey({ key: Buffer.from(kind === "user" ? userKey : serviceKey, "base64"), format: "pem" }));
}

async function request(path: string, bearer: string, method = "GET", body?: object): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method, headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(40_000), redirect: "error",
  });
}

test("live Core/VMS erasure preserves frozen artifacts across exact replay and a delayed OPEN", { timeout: 180_000 }, async (t) => {
  const database = createDatabaseClient(coreUrl);
  // Provider observations are read-only: no tombstone inserts, lock hooks,
  // trigger disabling, destructive resets or provider cleanup from this suite.
  const observer = new Pool({
    connectionString: vmsDatabaseUrl, max: 2, connectionTimeoutMillis: 5_000,
    options: "-c default_transaction_read_only=on -c statement_timeout=5000",
  });
  let app: ReturnType<typeof buildApp> | undefined;
  const releaseOpen = Promise.withResolvers<void>();
  let delayedPass: ReturnType<ReturnType<typeof createOpenDeliveryService>["runOnce"]> | undefined;
  try {
    assert.equal(await database.prisma.user.count(), 0, "use a fresh isolated Core database");
    assert.equal(await database.prisma.motionCommand.count(), 0);
    assert.equal(await database.prisma.accountErasureEvent.count(), 0);
    const providerDatabase = await observer.query<{ database: string; motions: number; tombstones: number }>(
      "SELECT current_database() AS database, (SELECT count(*)::integer FROM motion) AS motions, (SELECT count(*)::integer FROM erased_subject) AS tombstones",
    );
    assert.equal(providerDatabase.rows[0]!.motions, 0, "use a fresh isolated VMS database");
    assert.equal(providerDatabase.rows[0]!.tombstones, 0);
    assert.ok(providerDatabase.rows[0]!.database.endsWith("_test"));
    const health = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(5_000) });
    assert.equal(health.status, 200, "VMS must be ready before running acceptance");

    const auth = createAuthService({
      repository: createAuthRepository(database.prisma), passwords: await createPasswordService(),
      accessTokens: createAccessTokenService(randomBytes(32)), refreshCredentials: createRefreshCredentialService(),
    });
    const organizations = createOrganizationsRepository(database.prisma);
    app = buildApp({
      auth, database, logger: false,
      organizations: createOrganizationsService({ repository: organizations }),
      invitations: createInvitationsService({ repository: createInvitationsRepository(database.prisma), organizations, tokens: createInvitationTokenService() }),
      memberships: createMembershipsService({ repository: createMembershipsRepository(database.prisma), organizations }),
      organizationRequests: createOrganizationRequestsService({ repository: createOrganizationRequestsRepository(database.prisma), superUserIds: new Set() }),
    });
    const credentials = { email: `integration-${randomUUID()}@example.test`, password: randomBytes(24).toString("base64") };
    const registration = await app.inject({ method: "POST", url: "/auth/register", payload: credentials });
    assert.equal(registration.statusCode, 201);
    const subjectId = registration.json<{ id: string }>().id;
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: credentials });
    assert.equal(login.statusCode, 200);
    const session = login.json<{ accessToken: string; refreshToken: string }>();
    const organizationId = randomUUID(), unitIds = [randomUUID(), randomUUID()];
    await database.prisma.organization.create({ data: { id: organizationId, name: "Erasure integration" } });
    for (const [index, unitId] of unitIds.entries()) {
      await database.prisma.unit.create({ data: { id: unitId, organizationId, number: `I${index}` } });
      await database.prisma.membership.create({ data: { id: randomUUID(), userId: subjectId, organizationId, unitId, type: "OWNER" } });
    }
    const administrator = await database.prisma.user.create({ data: { id: randomUUID() } });
    await database.prisma.organizationAdmin.create({
      data: { id: randomUUID(), userId: administrator.id, organizationId },
    });
    const publication = createMotionPublicationRepository(database.prisma);
    const motionIds = [randomUUID(), randomUUID(), randomUUID()];
    const now = new Date();
    const opensAt = new Date(now.getTime() + 8_000);
    const closesAt = new Date(opensAt.getTime() + 1_800_000);
    for (const motionId of motionIds) {
      await database.prisma.motion.create({ data: {
        id: motionId, organizationId, status: "DRAFT",
        title: "Erasure integration fixture",
        description: "YES approves the fixture. NO keeps the current arrangement.",
        voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000",
        opensAt, closesAt, createdByUserId: administrator.id, createdAt: now, updatedAt: now,
      } });
      assert.equal((await publication.publish(administrator.id, motionId))?.status, "PUBLISHED");
    }
    await delay(Math.max(0, opensAt.getTime() + 100 - Date.now()));
    const freeze = createMotionsRepository(database.prisma);
    for (const [index, motionId] of motionIds.entries()) {
      await freeze.freezeRosterAndEnqueueOpen({ motionId, frozenAt: new Date(opensAt.getTime() + index) });
    }
    const commandIds = await Promise.all(motionIds.map(async (motionId) =>
      (await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } })).id));
    const delivery = createMotionDeliveryRepository(database.prisma);
    const openWorker = (transport: typeof fetch = fetch) => createOpenDeliveryService({
      repository: delivery, client: createVmsOpenClient({ baseUrl, privateKeyBase64: serviceKey, requestTimeoutMs: 40_000, fetch: transport }),
      logger, enabled: true, batchSize: 1,
    });
    for (const index of [0, 1]) {
      assert.equal((await openWorker().runOnce()).delivered, 1);
      assert.equal((await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandIds[index]! } })).status, "DELIVERED");
    }
    const userBearer = await token("user", subjectId);
    for (const motionId of motionIds.slice(0, 2)) {
      const ballot = await request(`/motions/${motionId}/ballots`, userBearer, "POST", { unit_id: unitIds[0], choice: "yes" });
      assert.equal(ballot.status, 201, "the erased subject must be eligible before erasure");
      await ballot.json();
    }
    // Prepare sealed artifacts through the documented provider route. This is
    // not an assertion that a Core SEAL dispatcher has been implemented.
    const sealedId = motionIds[1]!;
    const seal = await request(`/motions/${sealedId}/seal`, await token("service"), "POST");
    assert.equal(seal.status, 200);
    await seal.json();
    const artifacts = async (motionId: string) => {
      const tally = await request(`/motions/${motionId}/tally`, await token("service"));
      const receipt = await request(`/motions/${motionId}/receipt/${unitIds[0]}`, await token("service"));
      assert.equal(tally.status, 200); assert.equal(receipt.status, 200);
      const proof = await observer.query<{ proof: unknown }>("SELECT row_to_json(r) AS proof FROM roster_commitment r WHERE motion_id = $1", [motionId]);
      assert.equal(proof.rowCount, 1);
      return { tally: await tally.json(), receipt: await receipt.json(), proof: proof.rows[0]!.proof };
    };
    const before = await artifacts(sealedId);
    const frozenPayloads = await Promise.all(commandIds.map(async (commandId, index) => {
      const snapshot = await delivery.getSnapshot({ commandId, motionId: motionIds[index]!, type: "OPEN", attemptCount: 0, leaseToken: randomUUID(), leaseExpiresAt: new Date() });
      assert.ok(snapshot !== null);
      return serializeMotionOpen(snapshot);
    }));

    const started = Promise.withResolvers<void>();
    delayedPass = openWorker(async (input, init) => {
      started.resolve();
      await releaseOpen.promise;
      return fetch(input, init);
    }).runOnce();
    void delayedPass.catch((error: unknown) => started.reject(error));
    await started.promise;
    const dispatched = await database.prisma.deliveryAttempt.findFirstOrThrow({ where: { motionCommandId: commandIds[2]! } });
    assert.equal(dispatched.state, "DISPATCHING");

    const erased = await app.inject({ method: "POST", url: "/auth/account-erasure", headers: { authorization: `Bearer ${session.accessToken}` }, payload: { password: credentials.password } });
    assert.equal(erased.statusCode, 204);
    const user = await database.prisma.user.findUniqueOrThrow({ where: { id: subjectId } });
    assert.equal(user.email, null); assert.equal(user.passwordHash, null); assert.ok(user.anonymizedAt !== null);
    const event = await database.prisma.accountErasureEvent.findFirstOrThrow({ where: { subjectId } });
    const eraseRepository = createAccountErasureDeliveryRepository(database.prisma);
    const eraseClient = createVmsErasureClient({ baseUrl, privateKeyBase64: erasureKey, issuer: "core", requestTimeoutMs: 15_000 });
    const eraseWorker = createErasureDeliveryService({ repository: eraseRepository, client: eraseClient, logger, intervalSeconds: 30, batchSize: 1, leaseSeconds: 120, maxBackoffSeconds: 3_600, enabled: true });
    assert.equal((await eraseWorker.runOnce()).delivered, 1);
    const tombstone = await observer.query<{ event_id: string; subject_id: string; erased_at: string }>("SELECT event_id, subject_id, erased_at FROM erased_subject WHERE event_id = $1", [event.id]);
    assert.equal(tombstone.rowCount, 1);
    assert.equal(tombstone.rows[0]!.subject_id, subjectId);
    assert.equal(tombstone.rows[0]!.erased_at, event.erasedAt.toISOString());

    assert.equal(await eraseWorker.requeueTerminal(event.id), true);
    assert.equal((await eraseWorker.runOnce()).delivered, 1);
    assert.deepEqual(await database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: event.id } }), event);
    assert.equal((await observer.query("SELECT event_id FROM erased_subject WHERE subject_id = $1", [subjectId])).rowCount, 1);
    releaseOpen.resolve();
    assert.equal((await delayedPass).delivered, 1);
    assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: dispatched.id } })).outcome, "delivered");
    for (const [index, motionId] of motionIds.entries()) {
      const replay = await createVmsOpenClient({ baseUrl, privateKeyBase64: serviceKey, requestTimeoutMs: 40_000 }).open(
        (await delivery.getSnapshot({ commandId: commandIds[index]!, motionId, type: "OPEN", attemptCount: 0, leaseToken: randomUUID(), leaseExpiresAt: new Date() }))!,
      );
      assert.equal(replay.kind, "success");
      if (replay.kind === "success") {
        assert.equal(replay.txHash, (await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandIds[index]! } })).providerTxHash);
      }
      const rows = await observer.query<{ unit_id: string; weight: string; user_id: string | null }>("SELECT unit_id, weight::text, user_id FROM roster_entry WHERE motion_id = $1 ORDER BY unit_id", [motionId]);
      assert.equal(rows.rowCount, 2);
      assert.deepEqual(rows.rows.map((row) => row.unit_id), [...unitIds].sort());
      assert.ok(rows.rows.every((row) => row.user_id === null && row.weight === "1.0000"));
      const snapshot = await delivery.getSnapshot({ commandId: commandIds[index]!, motionId, type: "OPEN", attemptCount: 0, leaseToken: randomUUID(), leaseExpiresAt: new Date() });
      assert.ok(snapshot !== null);
      assert.deepEqual(serializeMotionOpen(snapshot), frozenPayloads[index]);
    }
    const forbidden = await request(`/motions/${motionIds[0]}/ballots`, userBearer, "POST", { unit_id: unitIds[0], choice: "no" });
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await forbidden.json(), { detail: "voter is not authorized" });
    // The pre-erasure YES must still count when sealing happens after erasure;
    // the rejected replacement must not change the hash-anchored ballot.
    const sealedAfterErasureId = motionIds[0]!;
    const sealAfterErasure = await request(`/motions/${sealedAfterErasureId}/seal`, await token("service"), "POST");
    assert.equal(sealAfterErasure.status, 200);
    await sealAfterErasure.json();
    const afterErasure = await artifacts(sealedAfterErasureId);
    for (const result of [afterErasure.tally, afterErasure.receipt]) {
      assert.partialDeepStrictEqual(result, {
        motion_id: sealedAfterErasureId, outcome: "passed",
        tally_yes: "1.0000", tally_no: "0.0000", quorum_met: true,
      });
    }
    assert.partialDeepStrictEqual(afterErasure.receipt, { unit_id: unitIds[0], choice: "yes", weight: "1.0000" });
    assert.deepEqual(await artifacts(sealedId), before, "erasure/replay must preserve roots, proofs, receipts, tally and decision");
    const current = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${session.accessToken}` } });
    assert.equal(current.statusCode, 401);
    const refresh = await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: session.refreshToken } });
    assert.equal(refresh.statusCode, 401);
    t.diagnostic(`Verified sealed-after-erasure/sealed-before-erasure/delayed motions ${motionIds.join(", ")} and exact erasure event ${event.id}`);
  } finally {
    releaseOpen.resolve();
    await delayedPass?.catch(() => {});
    await app?.close();
    await observer.end();
    await database.disconnect();
    // Rows intentionally remain for inspection. Destroy disposable databases
    // outside this harness; never disable immutable-history triggers to clean up.
  }
});

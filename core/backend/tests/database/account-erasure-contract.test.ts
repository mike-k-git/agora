import { assertAccountErased } from "../helpers/account-erasure-result";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { getPostgresErrorCode } from "../../src/database/errors";
import { createAccountErasureDeliveryRepository } from "../../src/modules/auth/erasure-delivery-repository";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { publishFixtureMotion } from "../helpers/publication-database";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

interface Fixture {
  activeMembershipId: string;
  claimedInviteId: string;
  closedMembershipId: string;
  eventId: string;
  email: string;
  organizationId: string;
  organizationRequestId: string;
  passwordHash: string;
  pendingInviteId: string;
  userId: string;
}

async function waitForBlockedBackend(
  database: DatabaseClient,
  blockingBackendPid: number,
): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await database.prisma.$queryRaw<Array<{ pid: number }>>`
      SELECT pid::integer
      FROM pg_stat_activity
      WHERE ${blockingBackendPid} = ANY(pg_blocking_pids(pid))
      ORDER BY pid
      LIMIT 1
    `;

    if (rows[0] !== undefined) {
      return rows[0].pid;
    }
    await delay(10);
  }

  throw new Error(`Expected work blocked by backend ${blockingBackendPid}`);
}

async function waitForBlockedCount(
  database: DatabaseClient,
  blockingBackendPid: number,
  expectedCount: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await database.prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::integer AS "count"
      FROM pg_stat_activity
      WHERE ${blockingBackendPid} = ANY(pg_blocking_pids(pid))
    `;

    if ((rows[0]?.count ?? 0) >= expectedCount) {
      return;
    }
    await delay(10);
  }

  throw new Error(
    `Expected ${expectedCount} operations blocked by backend ${blockingBackendPid}`,
  );
}

async function installPausedErasureTrigger(
  database: DatabaseClient,
): Promise<void> {
  await database.prisma.$executeRaw`
    CREATE OR REPLACE FUNCTION test_pause_account_erasure()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF OLD.anonymized_at IS NULL
         AND NEW.anonymized_at IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(92426011);
      END IF;
      RETURN NEW;
    END;
    $$
  `;
  await database.prisma.$executeRaw`
    CREATE TRIGGER test_pause_account_erasure
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION test_pause_account_erasure()
  `;
}

async function removePausedErasureTrigger(
  database: DatabaseClient,
): Promise<void> {
  await database.prisma.$executeRaw`
    DROP TRIGGER IF EXISTS test_pause_account_erasure ON users
  `;
  await database.prisma.$executeRaw`
    DROP FUNCTION IF EXISTS test_pause_account_erasure()
  `;
}

interface HeldErasurePause {
  backendPid: number;
  done: Promise<void>;
  release(): void;
}

const REFRESH_FAMILY_LOCK_NAME_PREFIX = "agora-core:refresh-family:v1:";

async function holdErasurePause(
  database: DatabaseClient,
): Promise<HeldErasurePause> {
  const acquired = Promise.withResolvers<number>();
  const released = Promise.withResolvers<void>();
  const done = database.prisma.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ backendPid: number }>>`
        SELECT pg_backend_pid()::integer AS "backendPid"
        FROM pg_advisory_xact_lock(92426011)
      `;
      acquired.resolve(rows[0].backendPid);
      await released.promise;
    },
    { timeout: 10_000 },
  );
  void done.catch((error: unknown) => acquired.reject(error));
  return {
    backendPid: await acquired.promise,
    done,
    release: () => released.resolve(),
  };
}

async function holdRefreshFamilyLock(
  database: DatabaseClient,
  familyId: string,
): Promise<HeldErasurePause> {
  const acquired = Promise.withResolvers<number>();
  const released = Promise.withResolvers<void>();
  const lockName = `${REFRESH_FAMILY_LOCK_NAME_PREFIX}${familyId}`;
  const done = database.prisma.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ backendPid: number }>>`
        SELECT pg_backend_pid()::integer AS "backendPid"
        FROM pg_advisory_xact_lock(
          hashtextextended(${lockName}::text, 0::bigint)
        )
      `;
      acquired.resolve(rows[0].backendPid);
      await released.promise;
    },
    { timeout: 10_000 },
  );
  void done.catch((error: unknown) => acquired.reject(error));
  return {
    backendPid: await acquired.promise,
    done,
    release: () => released.resolve(),
  };
}

async function createFixture(
  database: DatabaseClient,
  createdAt: Date,
): Promise<Fixture> {
  const userId = randomUUID();
  const organizationId = randomUUID();
  const unitId = randomUUID();
  const activeMembershipId = randomUUID();
  const closedMembershipId = randomUUID();
  const claimedInviteId = randomUUID();
  const pendingInviteId = randomUUID();
  const organizationRequestId = randomUUID();
  const passwordHash = "$argon2id$fixture-hash";
  const email = `erase-${userId}@example.com`;
  const previouslyClosedAt = new Date(createdAt.getTime() + 10_000);

  await database.prisma.organization.create({
    data: { id: organizationId, name: "D11 fixture", createdAt, updatedAt: createdAt },
  });
  await database.prisma.unit.create({
    data: {
      id: unitId,
      organizationId,
      number: "D11",
      createdAt,
      updatedAt: createdAt,
    },
  });
  await database.prisma.user.create({
    data: {
      id: userId,
      email,
      firstName: "Personal",
      lastName: "Resident",
      passwordHash,
      oauthProvider: "provider",
      oauthSubject: "provider-subject",
      totpSecret: "totp-secret",
      createdAt,
      updatedAt: createdAt,
    },
  });
  await database.prisma.organizationAdmin.create({
    data: { id: randomUUID(), userId, organizationId, createdAt },
  });
  await database.prisma.membership.createMany({
    data: [
      {
        id: activeMembershipId,
        userId,
        organizationId,
        unitId,
        type: "OWNER",
        validFrom: createdAt,
        validTo: null,
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: closedMembershipId,
        userId,
        organizationId,
        unitId,
        type: "TENANT",
        validFrom: createdAt,
        validTo: previouslyClosedAt,
        createdAt,
        updatedAt: previouslyClosedAt,
      },
    ],
  });
  await database.prisma.invite.createMany({
    data: [
      {
        id: claimedInviteId,
        email,
        organizationId,
        unitId,
        role: "OWNER",
        tokenHash: randomUUID().replaceAll("-", ""),
        status: "CLAIMED",
        claimedByUserId: userId,
        claimedAt: createdAt,
        expiresAt: new Date(createdAt.getTime() + 3_600_000),
        createdAt,
        updatedAt: createdAt,
      },
      {
        id: pendingInviteId,
        email,
        organizationId,
        unitId,
        role: "TENANT",
        tokenHash: randomUUID().replaceAll("-", ""),
        status: "PENDING",
        claimedByUserId: null,
        expiresAt: new Date(createdAt.getTime() + 3_600_000),
        createdAt,
        updatedAt: createdAt,
      },
    ],
  });
  await database.prisma.organizationRequest.create({
    data: {
      id: organizationRequestId,
      requesterUserId: userId,
      organizationName: "D11 request",
      status: "PENDING",
      createdAt,
      updatedAt: createdAt,
    },
  });
  await database.prisma.refreshToken.createMany({
    data: [
      {
        id: randomUUID(),
        userId,
        familyId: randomUUID(),
        tokenHash: randomUUID().replaceAll("-", ""),
        expiresAt: new Date(createdAt.getTime() + 60_000),
        revokedAt: null,
        createdAt,
      },
      {
        id: randomUUID(),
        userId,
        familyId: randomUUID(),
        tokenHash: randomUUID().replaceAll("-", ""),
        expiresAt: new Date(createdAt.getTime() + 60_000),
        revokedAt: createdAt,
        createdAt,
      },
    ],
  });

  return {
    activeMembershipId,
    claimedInviteId,
    closedMembershipId,
    eventId: randomUUID(),
    email,
    organizationId,
    organizationRequestId,
    passwordHash,
    pendingInviteId,
    userId,
  };
}

async function createNoticeFixture(database: DatabaseClient, fixture: Fixture) {
  const otherUserId = randomUUID(), otherMembershipId = randomUUID(), secondMembershipId = randomUUID();
  const active = await database.prisma.membership.findUniqueOrThrow({ where: { id: fixture.activeMembershipId } });
  const secondUnitId = randomUUID();
  await database.prisma.unit.create({ data: { id: secondUnitId, organizationId: fixture.organizationId, number: "D11-notice" } });
  await database.prisma.user.create({ data: { id: otherUserId, email: `${otherUserId}@example.test`, passwordHash: "synthetic" } });
  await database.prisma.membership.createMany({ data: [
    { id: otherMembershipId, userId: otherUserId, unitId: active.unitId, organizationId: fixture.organizationId, type: "OWNER", validFrom: new Date(0) },
    { id: secondMembershipId, userId: fixture.userId, unitId: secondUnitId, organizationId: fixture.organizationId, type: "OWNER", validFrom: new Date(0) },
  ] });
  await publishFixtureMotion(database, { motionId: randomUUID(), organizationId: fixture.organizationId, actorUserId: fixture.userId });
  const readAt = new Date("2026-08-12T12:00:00.123Z");
  await database.prisma.notification.updateMany({ data: { readAt } });
  // End one tenure after actual publication: it remains this account's notice.
  await database.prisma.membership.update({ where: { id: secondMembershipId }, data: { validTo: new Date() } });
  await database.prisma.notification.createMany({ data: [
    { id: randomUUID(), recipientMembershipId: fixture.closedMembershipId, type: "legacy", readAt },
    { id: randomUUID(), recipientMembershipId: fixture.activeMembershipId, type: "legacy-unread", readAt: null },
    { id: randomUUID(), recipientMembershipId: null, type: "unlinked-legacy", readAt },
  ] });
  return { ownMembershipIds: new Set([fixture.activeMembershipId, fixture.closedMembershipId, secondMembershipId]),
    notices: await database.prisma.notification.findMany({ orderBy: { id: "asc" } }),
    journal: await database.prisma.motionStatusTransition.findMany({ orderBy: { id: "asc" } }) };
}

test("10.6-A: account erasure atomically pseudonymizes Core and queues one immutable event", async () => {
  const database = await createPublicationTestDatabase();
  const createdAt = new Date("2026-08-12T12:00:00.000Z");
  const erasedAt = new Date("2026-08-12T12:30:00.123Z");
  const fixture = await createFixture(database, createdAt);
  const repository = createAuthRepository(database.prisma, () => erasedAt);
  let replacementUserId: string | undefined;

  try {
    const noticeFixture = await createNoticeFixture(database, fixture);
    assert.deepEqual(
      await repository.eraseAccount({
        eventId: fixture.eventId,
        passwordHash: fixture.passwordHash,
        userId: fixture.userId,
      }),
      { kind: "erased", recipient: fixture.email, erasedAt },
    );

    const user = await database.prisma.user.findUniqueOrThrow({
      where: { id: fixture.userId },
    });
    assert.equal(user.email, null);
    assert.equal(user.firstName, null);
    assert.equal(user.lastName, null);
    assert.equal(user.passwordHash, null);
    assert.equal(user.oauthProvider, null);
    assert.equal(user.oauthSubject, null);
    assert.equal(user.totpSecret, null);
    assert.equal(user.anonymizedAt?.getTime(), erasedAt.getTime());
    assert.equal(user.updatedAt?.getTime(), erasedAt.getTime());
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { userId: fixture.userId },
      }),
      0,
    );
    assert.equal(
      await database.prisma.organizationAdmin.count({
        where: { userId: fixture.userId },
      }),
      0,
    );
    assert.equal(
      await database.prisma.invite.count({
        where: { claimedByUserId: fixture.userId },
      }),
      0,
    );
    assert.equal(
      await database.prisma.organizationRequest.count({
        where: { requesterUserId: fixture.userId },
      }),
      0,
    );
    const pendingInvite = await database.prisma.invite.findUniqueOrThrow({
      where: { id: fixture.pendingInviteId },
    });
    assert.equal(pendingInvite.status, "PENDING");
    assert.equal(pendingInvite.claimedByUserId, null);

    const memberships = await database.prisma.membership.findMany({
      where: { userId: fixture.userId },
      orderBy: { id: "asc" },
    });
    const active = memberships.find(
      (membership) => membership.id === fixture.activeMembershipId,
    );
    const closed = memberships.find(
      (membership) => membership.id === fixture.closedMembershipId,
    );
    assert.equal(active?.validTo?.getTime(), erasedAt.getTime());
    assert.equal(active?.updatedAt?.getTime(), erasedAt.getTime());
    assert.equal(closed?.validTo?.getTime(), createdAt.getTime() + 10_000);
    assert.equal(closed?.updatedAt?.getTime(), createdAt.getTime() + 10_000);

    const event = await database.prisma.accountErasureEvent.findUniqueOrThrow({
      where: { id: fixture.eventId },
      include: { delivery: true },
    });
    assert.equal(event.type, "core.account-erased.v1");
    assert.equal(event.schemaVersion, 1);
    assert.equal(event.subjectId, fixture.userId);
    assert.equal(event.erasedAt.toISOString(), "2026-08-12T12:30:00.123Z");
    assert.equal(event.delivery?.status, "PENDING");
    assert.deepEqual(await database.prisma.notification.findMany({ orderBy: { id: "asc" } }), noticeFixture.notices.map((notice) =>
      notice.recipientMembershipId !== null && noticeFixture.ownMembershipIds.has(notice.recipientMembershipId)
        ? { ...notice, readAt: null } : notice), "retain exact rows; clear only this account's read timing, including ended tenures");
    assert.deepEqual(await database.prisma.motionStatusTransition.findMany({ orderBy: { id: "asc" } }), noticeFixture.journal);

    await assert.rejects(
      database.prisma.accountErasureDelivery.delete({
        where: { eventId: fixture.eventId },
      }),
    );
    await assert.rejects(
      database.prisma.$executeRaw`
        UPDATE account_erasure_deliveries
        SET event_id = ${randomUUID()}::uuid
        WHERE event_id = ${fixture.eventId}::uuid
      `,
      (error) => getPostgresErrorCode(error) === "55000",
    );

    await assert.rejects(
      database.prisma.accountErasureEvent.update({
        where: { id: fixture.eventId },
        data: { erasedAt: new Date("2026-08-12T12:30:01.123Z") },
      }),
    );
    await assert.rejects(
      database.prisma.accountErasureEvent.delete({
        where: { id: fixture.eventId },
      }),
    );
    await assert.rejects(
      database.prisma.user.update({
        where: { id: fixture.userId },
        data: { anonymizedAt: null },
      }),
    );
    await assert.rejects(
      database.prisma.user.update({
        where: { id: fixture.userId },
        data: { email: fixture.email },
      }),
    );

    const replacement = await repository.createPasswordUser(
      fixture.email,
      "$argon2id$unrelated-replacement",
    );
    replacementUserId = replacement.id;
    assert.notEqual(replacement.id, fixture.userId);
    assert.equal(
      await database.prisma.membership.count({
        where: { userId: replacement.id },
      }),
      0,
    );
    assert.equal(
      await database.prisma.organizationAdmin.count({
        where: { userId: replacement.id },
      }),
      0,
    );
  } finally {
    if (replacementUserId !== undefined) {
      await database.prisma.user.deleteMany({
        where: { id: replacementUserId },
      });
    }
    await database.disconnect();
  }
});

test("10.6-A: an erasure event cannot commit without durable delivery state", async () => {
  const database = await createPublicationTestDatabase();
  const createdAt = new Date("2026-08-12T12:45:00.000Z");
  const fixture = await createFixture(database, createdAt);

  try {
    await assert.rejects(
      database.prisma.$transaction(async (transaction) => {
        await transaction.accountErasureEvent.create({
          data: {
            id: randomUUID(),
            type: "core.account-erased.v1",
            schemaVersion: 1,
            subjectId: fixture.userId,
            erasedAt: createdAt,
          },
        });
      }),
      (error) => getPostgresErrorCode(error) === "23514",
    );
    assert.equal(
      await database.prisma.accountErasureEvent.count({
        where: { subjectId: fixture.userId },
      }),
      0,
    );
  } finally {
    await database.disconnect();
  }
});

test("delivery claims lease pending events and makes a second worker skip the lease", async () => {
  const database = await createPublicationTestDatabase();
  const createdAt = new Date("2026-08-12T13:00:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const repository = createAccountErasureDeliveryRepository(database.prisma);

  try {
    await database.prisma.accountErasureEvent.create({
      data: {
        id: fixture.eventId,
        type: "core.account-erased.v1",
        schemaVersion: 1,
        subjectId: fixture.userId,
        erasedAt: createdAt,
        delivery: {
          create: {
            status: "PENDING",
            nextAttemptAt: createdAt,
            attemptCount: 0,
          },
        },
      },
    });

    const first = await repository.claimPending(10, 60);
    assert.equal(first.length, 1);
    assert.equal(first[0]?.eventId, fixture.eventId);
    assert.equal(first[0]?.subjectId, fixture.userId);
    assert.equal(first[0]?.attemptCount, 1);

    const second = await repository.claimPending(10, 60);
    assert.deepEqual(second, []);

    const leased = await database.prisma.accountErasureDelivery.findUniqueOrThrow({
      where: { eventId: fixture.eventId },
    });
    assert.equal(leased.attemptCount, 1);
    assert.equal(leased.nextAttemptAt.getTime(), createdAt.getTime());
    assert.equal(leased.leaseToken, first[0]!.leaseToken);
    assert.equal(leased.leaseExpiresAt?.getTime(), first[0]!.leaseExpiresAt.getTime());

    assert.equal(await repository.beginDispatch(first[0]!), true);
    assert.equal(await repository.markDelivered(first[0]!), true);
    const delivered =
      await database.prisma.accountErasureDelivery.findUniqueOrThrow({
        where: { eventId: fixture.eventId },
      });
    assert.equal(delivered.status, "DELIVERED");

    assert.equal(
      await repository.requeueTerminal(fixture.eventId),
      true,
    );
    const replay = await repository.claimPending(10, 60);
    assert.equal(replay.length, 1);
    assert.notEqual(replay[0]!.leaseToken, first[0]!.leaseToken);
  } finally {
    await database.disconnect();
  }
});

test("10.6-A: account erasure rolls back when immutable enqueue fails", async () => {
  const database = await createPublicationTestDatabase();
  const createdAt = new Date("2026-08-12T13:00:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const repository = createAuthRepository(database.prisma, () => new Date());

  try {
    const noticeFixture = await createNoticeFixture(database, fixture);
    await database.prisma.accountErasureEvent.create({
      data: {
        id: fixture.eventId,
        type: "core.account-erased.v1",
        schemaVersion: 1,
        subjectId: fixture.userId,
        erasedAt: createdAt,
        delivery: {
          create: {
            status: "PENDING",
            nextAttemptAt: createdAt,
            attemptCount: 0,
          },
        },
      },
    });

    await assert.rejects(
      repository.eraseAccount({
        eventId: randomUUID(),
        passwordHash: fixture.passwordHash,
        userId: fixture.userId,
      }),
    );

    const user = await database.prisma.user.findUniqueOrThrow({
      where: { id: fixture.userId },
    });
    assert.notEqual(user.email, null);
    assert.equal(user.passwordHash, fixture.passwordHash);
    assert.equal(user.anonymizedAt, null);
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { userId: fixture.userId },
      }),
      2,
    );
    assert.equal(
      await database.prisma.organizationAdmin.count({
        where: { userId: fixture.userId },
      }),
      1,
    );
    assert.equal(
      await database.prisma.invite.count({
        where: { claimedByUserId: fixture.userId },
      }),
      1,
    );
    assert.equal(
      await database.prisma.organizationRequest.count({
        where: { requesterUserId: fixture.userId },
      }),
      1,
    );
    const activeMembership = await database.prisma.membership.findUniqueOrThrow({
      where: { id: fixture.activeMembershipId },
    });
    assert.equal(activeMembership.validTo, null);
    assert.deepEqual(await database.prisma.notification.findMany({ orderBy: { id: "asc" } }), noticeFixture.notices,
      "later outbox failure must roll back read-timestamp clearing with the rest of D11");
    assert.deepEqual(await database.prisma.motionStatusTransition.findMany({ orderBy: { id: "asc" } }), noticeFixture.journal);
  } finally {
    await database.disconnect();
  }
});

test("notice read timing is untouched by refused erasure and is cleared once under concurrent erasure", async () => {
  const database = await createPublicationTestDatabase();
  try {
    const fixture = await createFixture(database, new Date("2026-08-12T14:00:00Z"));
    const notices = await createNoticeFixture(database, fixture);
    const repository = createAuthRepository(database.prisma);
    assert.equal(await repository.eraseAccount({ userId: fixture.userId, passwordHash: "wrong", eventId: randomUUID() }), "not-authorized");
    assert.deepEqual(await database.prisma.notification.findMany({ orderBy: { id: "asc" } }), notices.notices);
    const results = await Promise.all([1, 2].map(() => repository.eraseAccount({
      userId: fixture.userId, passwordHash: fixture.passwordHash, eventId: randomUUID(),
    })));
    assert.equal(results.filter((result) => result === "not-authorized").length, 1);
    const erased = results.find((result) => result !== "not-authorized");
    assertAccountErased(erased);
    assert.equal(erased.recipient, fixture.email);
    assert.deepEqual(await database.prisma.notification.findMany({ orderBy: { id: "asc" } }), notices.notices.map((notice) =>
      notice.recipientMembershipId !== null && notices.ownMembershipIds.has(notice.recipientMembershipId)
        ? { ...notice, readAt: null } : notice));
    assert.equal(await database.prisma.accountErasureEvent.count({ where: { subjectId: fixture.userId } }), 1);
  } finally { await database.disconnect(); }
});

test("concurrent account erasures produce one event and one generic loser", async () => {
  const database = await createPublicationTestDatabase();
  const secondDatabase = createDatabaseClient(publicationDatabaseUrl(database));
  const createdAt = new Date("2026-08-12T14:00:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const repository = createAuthRepository(database.prisma);
  const secondRepository = createAuthRepository(secondDatabase.prisma);

  try {
    const results = await Promise.all([
      repository.eraseAccount({
        eventId: randomUUID(),
        passwordHash: fixture.passwordHash,
        userId: fixture.userId,
      }),
      secondRepository.eraseAccount({
        eventId: randomUUID(),
        passwordHash: fixture.passwordHash,
        userId: fixture.userId,
      }),
    ]);

    assert.equal(results.filter((result) => result === "not-authorized").length, 1);
    const winner = results.find((result) => result !== "not-authorized");
    assert.ok(winner);
    assert.equal(winner.kind, "erased");
    assert.equal(winner.recipient, fixture.email);
    assert.ok(Number.isFinite(winner.erasedAt.getTime()));
    assert.equal(
      await database.prisma.accountErasureEvent.count({
        where: { subjectId: fixture.userId },
      }),
      1,
    );
  } finally {
    await secondDatabase.disconnect();
    await database.disconnect();
  }
});

test("production erasure prevents waiting login and refresh from recreating credentials", async () => {
  const database = await createPublicationTestDatabase();
  const fixtureUrl = publicationDatabaseUrl(database);
  const erasureDatabase = createDatabaseClient(fixtureUrl);
  const loginDatabase = createDatabaseClient(fixtureUrl);
  const refreshDatabase = createDatabaseClient(fixtureUrl);
  const logoutDatabase = createDatabaseClient(fixtureUrl);
  const controlDatabase = createDatabaseClient(fixtureUrl);
  const createdAt = new Date("2026-08-12T14:30:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const refreshCredentials = createRefreshCredentialService();
  const initial = refreshCredentials.generate();
  const loginCredential = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  const familyId = randomUUID();
  const erasureRepository = createAuthRepository(erasureDatabase.prisma);
  const loginRepository = createAuthRepository(loginDatabase.prisma);
  const refreshRepository = createAuthRepository(refreshDatabase.prisma);
  const logoutRepository = createAuthRepository(logoutDatabase.prisma);
  let heldPause: HeldErasurePause | undefined;
  let erasure: ReturnType<typeof erasureRepository.eraseAccount> | undefined;
  let login: ReturnType<typeof loginRepository.createRefreshSession> | undefined;
  let refresh: ReturnType<typeof refreshRepository.rotateRefreshSession> | undefined;
  let logout: ReturnType<typeof logoutRepository.revokeRefreshFamily> | undefined;
  let cleanup: ReturnType<typeof loginRepository.deleteExpiredRefreshFamilies> | undefined;

  try {
    await database.prisma.refreshToken.create({
      data: {
        id: randomUUID(),
        userId: fixture.userId,
        familyId,
        tokenHash: initial.tokenHash,
        expiresAt: new Date(createdAt.getTime() + 60_000),
        revokedAt: null,
        createdAt,
      },
    });
    await installPausedErasureTrigger(controlDatabase);
    heldPause = await holdErasurePause(controlDatabase);
    erasure = erasureRepository.eraseAccount({
      eventId: randomUUID(),
      passwordHash: fixture.passwordHash,
      userId: fixture.userId,
    });
    const erasureBackendPid = await waitForBlockedBackend(
      database,
      heldPause.backendPid,
    );

    login = loginRepository.createRefreshSession({
      id: randomUUID(),
      userId: fixture.userId,
      familyId: randomUUID(),
      tokenHash: loginCredential.tokenHash,
      expiresAt: new Date(createdAt.getTime() + 60_000),
      createdAt,
    });
    refresh = refreshRepository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: { id: randomUUID(), tokenHash: successor.tokenHash },
    });
    logout = logoutRepository.revokeRefreshFamily({
      tokenHash: initial.tokenHash,
    });
    cleanup = loginRepository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: new Date(createdAt.getTime() + 60_000),
    });
    await waitForBlockedCount(database, erasureBackendPid, 3);
    assert.deepEqual((await cleanup).summary, {
      processedFamilies: 3,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 3,
      failedFamilies: 0,
    });

    heldPause.release();
    const erased = await erasure;
    assert.ok(erased && erased !== "not-authorized");
    assert.equal(erased.kind, "erased");
    assert.equal(erased.recipient, fixture.email);
    const [loginResult, refreshResult] = await Promise.all([
      login,
      refresh,
      logout,
    ]);
    assert.equal(loginResult, "invalid-user");
    assert.deepEqual(refreshResult, { kind: "invalid" });
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { userId: fixture.userId },
      }),
      0,
    );
    assert.equal(
      await database.prisma.accountErasureEvent.count({
        where: { subjectId: fixture.userId },
      }),
      1,
    );
  } finally {
    heldPause?.release();
    await Promise.all([
      heldPause?.done.catch(() => {}),
      erasure?.catch(() => {}),
      login?.catch(() => {}),
      refresh?.catch(() => {}),
      logout?.catch(() => {}),
      cleanup?.catch(() => {}),
    ]);
    await removePausedErasureTrigger(controlDatabase);
    await Promise.all([
      erasureDatabase.disconnect(),
      loginDatabase.disconnect(),
      refreshDatabase.disconnect(),
      logoutDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
    await database.disconnect();
  }
});

test("production erasure waits for rotation and deletes its successor", async () => {
  const database = await createPublicationTestDatabase();
  const fixtureUrl = publicationDatabaseUrl(database);
  const rotationDatabase = createDatabaseClient(fixtureUrl);
  const erasureDatabase = createDatabaseClient(fixtureUrl);
  const controlDatabase = createDatabaseClient(fixtureUrl);
  const createdAt = new Date("2026-08-12T14:45:00.000Z");
  const operationAt = new Date(createdAt.getTime() + 1_000);
  const fixture = await createFixture(database, createdAt);
  const refreshCredentials = createRefreshCredentialService();
  const initial = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  const familyId = randomUUID();
  const rotationRepository = createAuthRepository(
    rotationDatabase.prisma,
    () => operationAt,
  );
  const erasureRepository = createAuthRepository(
    erasureDatabase.prisma,
    () => operationAt,
  );
  let heldFamily: HeldErasurePause | undefined;
  let rotation: ReturnType<typeof rotationRepository.rotateRefreshSession> | undefined;
  let erasure: ReturnType<typeof erasureRepository.eraseAccount> | undefined;

  try {
    await database.prisma.refreshToken.create({
      data: {
        id: randomUUID(),
        userId: fixture.userId,
        familyId,
        tokenHash: initial.tokenHash,
        expiresAt: new Date(createdAt.getTime() + 60_000),
        revokedAt: null,
        createdAt,
      },
    });
    heldFamily = await holdRefreshFamilyLock(controlDatabase, familyId);
    rotation = rotationRepository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: { id: randomUUID(), tokenHash: successor.tokenHash },
    });
    const rotationBackendPid = await waitForBlockedBackend(
      database,
      heldFamily.backendPid,
    );
    erasure = erasureRepository.eraseAccount({
      eventId: randomUUID(),
      passwordHash: fixture.passwordHash,
      userId: fixture.userId,
    });
    await waitForBlockedBackend(database, rotationBackendPid);

    heldFamily.release();
    assert.equal((await rotation).kind, "rotated");
    assert.deepEqual(await erasure, { kind: "erased", recipient: fixture.email, erasedAt: operationAt });
    await heldFamily.done;
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { userId: fixture.userId },
      }),
      0,
    );
  } finally {
    heldFamily?.release();
    await Promise.all([
      heldFamily?.done.catch(() => {}),
      rotation?.catch(() => {}),
      erasure?.catch(() => {}),
    ]);
    await Promise.all([
      rotationDatabase.disconnect(),
      erasureDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
    await database.disconnect();
  }
});

test("account erasure lock timeout is retryable and leaves no partial state", async () => {
  const database = await createPublicationTestDatabase();
  const erasureDatabase = createDatabaseClient(publicationDatabaseUrl(database));
  const createdAt = new Date("2026-08-12T15:00:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = database.prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE id = ${fixture.userId}::uuid FOR UPDATE
    `;
    locked.resolve();
    await release.promise;
  });
  const repository = createAuthRepository(erasureDatabase.prisma, undefined, {
    lockTimeoutMs: 50,
    statementTimeoutMs: 200,
  });

  try {
    await locked.promise;
    await assert.rejects(
      repository.eraseAccount({
        eventId: randomUUID(),
        passwordHash: fixture.passwordHash,
        userId: fixture.userId,
      }),
      (error) =>
        error instanceof UserLifecycleTimeoutError && error.statusCode === 503,
    );
    const user = await database.prisma.user.findUniqueOrThrow({
      where: { id: fixture.userId },
    });
    assert.notEqual(user.email, null);
    assert.equal(user.anonymizedAt, null);
    assert.equal(
      await database.prisma.accountErasureEvent.count({
        where: { subjectId: fixture.userId },
      }),
      0,
    );
  } finally {
    release.resolve();
    await held.catch(() => {});
    await erasureDatabase.disconnect();
    await database.disconnect();
  }
});

test("account erasure statement timeout is retryable and rolls back", async () => {
  const database = await createPublicationTestDatabase();
  const createdAt = new Date("2026-08-12T16:00:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const repository = createAuthRepository(database.prisma, undefined, {
    lockTimeoutMs: 25,
    statementTimeoutMs: 50,
  });

  try {
    await database.prisma.$executeRaw`
      CREATE OR REPLACE FUNCTION test_slow_account_erasure()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF OLD.anonymized_at IS NULL AND NEW.anonymized_at IS NOT NULL THEN
          PERFORM pg_sleep(0.2);
        END IF;
        RETURN NEW;
      END;
      $$
    `;
    await database.prisma.$executeRaw`
      CREATE TRIGGER test_slow_account_erasure
      BEFORE UPDATE ON users
      FOR EACH ROW
      EXECUTE FUNCTION test_slow_account_erasure()
    `;

    await assert.rejects(
      repository.eraseAccount({
        eventId: randomUUID(),
        passwordHash: fixture.passwordHash,
        userId: fixture.userId,
      }),
      (error) =>
        error instanceof UserLifecycleTimeoutError && error.statusCode === 503,
    );
    const user = await database.prisma.user.findUniqueOrThrow({
      where: { id: fixture.userId },
    });
    assert.notEqual(user.email, null);
    assert.equal(user.anonymizedAt, null);
    assert.equal(
      await database.prisma.accountErasureEvent.count({
        where: { subjectId: fixture.userId },
      }),
      0,
    );
  } finally {
    await database.prisma.$executeRaw`
      DROP TRIGGER IF EXISTS test_slow_account_erasure ON users
    `;
    await database.prisma.$executeRaw`
      DROP FUNCTION IF EXISTS test_slow_account_erasure()
    `;
    await database.disconnect();
  }
});

test("password session creation uses the same retryable lifecycle lock timeout", async () => {
  const database = await createPublicationTestDatabase();
  const sessionDatabase = createDatabaseClient(publicationDatabaseUrl(database));
  const createdAt = new Date("2026-08-12T17:00:00.000Z");
  const fixture = await createFixture(database, createdAt);
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = database.prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE id = ${fixture.userId}::uuid FOR UPDATE
    `;
    locked.resolve();
    await release.promise;
  });
  const repository = createAuthRepository(sessionDatabase.prisma, undefined, {
    lockTimeoutMs: 50,
    statementTimeoutMs: 200,
  });

  try {
    await locked.promise;
    await assert.rejects(
      repository.createRefreshSession({
        id: randomUUID(),
        userId: fixture.userId,
        familyId: randomUUID(),
        tokenHash: randomUUID().replaceAll("-", ""),
        expiresAt: new Date(createdAt.getTime() + 60_000),
        createdAt,
      }),
      (error) =>
        error instanceof UserLifecycleTimeoutError && error.statusCode === 503,
    );
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { userId: fixture.userId },
      }),
      2,
    );
  } finally {
    release.resolve();
    await held.catch(() => {});
    await sessionDatabase.disconnect();
    await database.disconnect();
  }
});

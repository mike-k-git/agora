import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Pool } from "pg";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import {
  createInvitationsRepository,
  PendingInviteExistsError,
} from "../../src/modules/invitations/repository";
import { createInvitationTokenService } from "../../src/modules/invitations/invitation-token";
import { ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX } from "../../src/modules/memberships/coordination";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

function makeInviteInput(
  actorUserId: string,
  overrides: { email?: string } = {},
) {
  const now = new Date("2026-08-13T12:00:00.000Z");
  const tokens = createInvitationTokenService();

  return {
    actorUserId,
    id: randomUUID(),
    email: overrides.email ?? "resident@agora.test",
    tokenHash: tokens.generate().tokenHash,
    expiresAt: new Date(now.getTime() + 604_800_000),
    createdAt: now,
    updatedAt: now,
  };
}

function makeClaimInput() {
  return {
    userId: randomUUID(),
    membershipId: randomUUID(),
    now: new Date("2026-08-13T12:00:00.000Z"),
  };
}

async function seedUser(database: DatabaseClient, userId: string, email?: string) {
  await database.prisma.user.create({ data: { id: userId, email } });
}

async function seedOrganizationUnit(database: DatabaseClient) {
  const organizationId = randomUUID();
  const unitId = randomUUID();
  const actorUserId = randomUUID();

  await seedUser(database, actorUserId);

  await database.prisma.organization.create({
    data: { id: organizationId, name: "Atlas Tower" },
  });
  await database.prisma.unit.create({
    data: {
      id: unitId,
      organizationId,
      number: `3B-${randomUUID().slice(0, 8)}`,
    },
  });

  return { actorUserId, organizationId, unitId };
}

async function cleanupInviteRows(
  database: DatabaseClient,
  inviteIds: string[],
  membershipIds: string[],
  organizationId: string,
  unitId: string,
  userIds: string[] = [],
): Promise<void> {
  await database.prisma.membership.deleteMany({
    where: { id: { in: membershipIds } },
  });
  await database.prisma.invite.deleteMany({
    where: { id: { in: inviteIds } },
  });
  await database.prisma.unit.deleteMany({ where: { id: unitId } });
  await database.prisma.organization.deleteMany({
    where: { id: organizationId },
  });
  await database.prisma.user.deleteMany({
    where: { id: { in: userIds } },
  });
}

test("at most one pending invite per email and organization", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma);
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const tokenHash = createInvitationTokenService().generate().tokenHash;
  const inviteIds: string[] = [];
  const userIds = [actorUserId];

  try {
    const first = await repository.createInvite({
      ...makeInviteInput(actorUserId, { email: "resident@agora.test" }),
      organizationId,
      unitId,
      role: "OWNER",
    });
    inviteIds.push(first.id);

    await assert.rejects(
      repository.createInvite({
        ...makeInviteInput(actorUserId, { email: "resident@agora.test" }),
        organizationId,
        unitId,
        role: "TENANT",
      }),
      (error: unknown) => error instanceof PendingInviteExistsError,
    );

    await repository.revokeInvite(first.id, new Date(), actorUserId);

    const replacement = await repository.createInvite({
      ...makeInviteInput(actorUserId, { email: "resident@agora.test" }),
      organizationId,
      unitId,
      role: "TENANT",
      tokenHash,
    });
    inviteIds.push(replacement.id);
    assert.equal(replacement.status, "PENDING");
  } finally {
    await cleanupInviteRows(
      database,
      inviteIds,
      [],
      organizationId,
      unitId,
      userIds,
    );
    await database.disconnect();
  }
});

test("invite claim waits for the organization roster boundary", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma, {
    lockTimeoutMs: 50,
    statementTimeoutMs: 100,
  });
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const claim = makeClaimInput();
  const inviteId = randomUUID();
  const tokenHash = createInvitationTokenService().generate().tokenHash;
  const localPool = new Pool({ connectionString: databaseUrl, max: 1 });
  const blocker = await localPool.connect();

  try {
    await seedUser(database, claim.userId, "waiting@example.com");
    await database.prisma.invite.create({
      data: {
        id: inviteId,
        email: "waiting@example.com",
        organizationId,
        unitId,
        role: "OWNER",
        tokenHash,
        status: "PENDING",
        expiresAt: new Date(claim.now.getTime() + 60_000),
        createdAt: claim.now,
        updatedAt: claim.now,
      },
    });
    await blocker.query("BEGIN");
    await blocker.query(
      `SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0::bigint))`,
      [`${ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX}${organizationId}`],
    );
    await assert.rejects(
      repository.claimInvite({ ...claim, tokenHash }),
      UserLifecycleTimeoutError,
    );
    assert.equal(
      (await database.prisma.invite.findUniqueOrThrow({ where: { id: inviteId } }))
        .status,
      "PENDING",
    );
    assert.equal(
      await database.prisma.membership.count({ where: { id: claim.membershipId } }),
      0,
    );
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    await localPool.end();
    await cleanupInviteRows(
      database,
      [inviteId],
      [claim.membershipId],
      organizationId,
      unitId,
      [actorUserId, claim.userId],
    );
    await database.disconnect();
  }
});

test("claiming creates the membership exactly once", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma);
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const first = await repository.createInvite({
    ...makeInviteInput(actorUserId),
    organizationId,
    unitId,
    role: "OWNER",
  });
  const claim = makeClaimInput();
  const inviteIds = [first.id];
  const membershipIds: string[] = [];
  const userIds = [actorUserId, claim.userId];

  try {
    await seedUser(database, claim.userId, first.email);

    const claimed = await repository.claimInvite({
      ...claim,
      tokenHash: first.tokenHash,
    });
    assert.equal(claimed.kind, "claimed");
    assert.equal(claimed.membership.unitId, unitId);
    assert.equal(claimed.membership.type, "OWNER");
    membershipIds.push(claimed.membership.id);

    const second = await repository.claimInvite({
      ...claim,
      membershipId: randomUUID(),
      tokenHash: first.tokenHash,
    });
    assert.deepEqual(second, { kind: "already-member" });
    assert.equal(await database.prisma.membership.count({ where: { organizationId } }), 1);

    const stored = await database.prisma.invite.findUnique({
      where: { id: first.id },
    });
    assert.equal(stored?.status, "CLAIMED");
    assert.equal(stored?.claimedByUserId, claim.userId);
  } finally {
    await cleanupInviteRows(
      database,
      inviteIds,
      membershipIds,
      organizationId,
      unitId,
      userIds,
    );
    await database.disconnect();
  }
});

test("an email mismatch leaves the invite pending for the matching account", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma);
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const invite = await repository.createInvite({
    ...makeInviteInput(actorUserId),
    organizationId,
    unitId,
    role: "OWNER",
  });
  const mismatch = makeClaimInput();
  const matching = makeClaimInput();

  try {
    await seedUser(database, mismatch.userId, "other@agora.test");
    await seedUser(database, matching.userId, invite.email);

    assert.deepEqual(
      await repository.claimInvite({ ...mismatch, tokenHash: invite.tokenHash }),
      { kind: "unclaimable" },
    );
    assert.deepEqual(await repository.findInviteById(invite.id), invite);
    assert.equal(await database.prisma.membership.count({ where: { organizationId } }), 0);

    const result = await repository.claimInvite({ ...matching, tokenHash: invite.tokenHash });
    assert.equal(result.kind, "claimed");
    assert.equal(result.membership.userId, matching.userId);
    assert.equal(result.membership.unitId, unitId);
    const stored = await repository.findInviteById(invite.id);
    assert.equal(stored?.status, "CLAIMED");
    assert.equal(stored.claimedByUserId, matching.userId);
  } finally {
    await cleanupInviteRows(
      database,
      [invite.id],
      [mismatch.membershipId, matching.membershipId],
      organizationId,
      unitId,
      [actorUserId, mismatch.userId, matching.userId],
    );
    await database.disconnect();
  }
});

test("claiming refuses users who already hold an active membership", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma);
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const first = await repository.createInvite({
    ...makeInviteInput(actorUserId),
    organizationId,
    unitId,
    role: "TENANT",
  });
  const claim = makeClaimInput();
  const inviteIds = [first.id];
  const membershipIds: string[] = [];
  const userIds = [actorUserId, claim.userId];

  try {
    await seedUser(database, claim.userId, first.email);
    await database.prisma.membership.create({
      data: {
        id: randomUUID(),
        userId: claim.userId,
        organizationId,
        unitId,
        type: "TENANT",
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
        validTo: null,
      },
    });

    const result = await repository.claimInvite({
      ...claim,
      tokenHash: first.tokenHash,
    });
    assert.deepEqual(result, { kind: "already-member" });
    assert.equal(first.status, "PENDING");
  } finally {
    await database.prisma.membership.deleteMany({
      where: { userId: claim.userId },
    });
    await cleanupInviteRows(
      database,
      inviteIds,
      membershipIds,
      organizationId,
      unitId,
      userIds,
    );
    await database.disconnect();
  }
});

test("expired invites and revoked invites cannot be claimed", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma);
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const now = new Date("2026-08-13T12:00:00.000Z");
  const expired = await repository.createInvite({
    ...makeInviteInput(actorUserId, { email: "expired@agora.test" }),
    organizationId,
    unitId,
    role: "TENANT",
    expiresAt: new Date(now.getTime() - 1_000),
  });
  const revoked = await repository.createInvite({
    ...makeInviteInput(actorUserId, { email: "revoked@agora.test" }),
    organizationId,
    unitId,
    role: "TENANT",
  });
  const inviteIds = [expired.id, revoked.id];
  const membershipIds: string[] = [];
  const expiredClaim = makeClaimInput();
  const revokedClaim = makeClaimInput();
  const userIds = [expiredClaim.userId, revokedClaim.userId];

  try {
    await seedUser(database, expiredClaim.userId, expired.email);
    await seedUser(database, revokedClaim.userId, revoked.email);

    const expiredResult = await repository.claimInvite({
      ...expiredClaim,
      tokenHash: expired.tokenHash,
    });
    assert.deepEqual(expiredResult, { kind: "unclaimable" });

    const revokeResult = await repository.revokeInvite(
      revoked.id,
      now,
      actorUserId,
    );
    assert.equal(revokeResult, "revoked");

    const revokedResult = await repository.claimInvite({
      ...revokedClaim,
      tokenHash: revoked.tokenHash,
    });
    assert.deepEqual(revokedResult, { kind: "unclaimable" });

    const alreadyRevoked = await repository.revokeInvite(
      revoked.id,
      now,
      actorUserId,
    );
    assert.equal(alreadyRevoked, "already-revoked");
  } finally {
    await cleanupInviteRows(
      database,
      inviteIds,
      membershipIds,
      organizationId,
      unitId,
      userIds,
    );
    await database.disconnect();
  }
});

test("revoke distinguishes missing, pending, and claimed invites", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createInvitationsRepository(database.prisma);
  const { actorUserId, organizationId, unitId } =
    await seedOrganizationUnit(database);
  const pending = await repository.createInvite({
    ...makeInviteInput(actorUserId, { email: "pending@agora.test" }),
    organizationId,
    unitId,
    role: "TENANT",
  });
  const claimed = await repository.createInvite({
    ...makeInviteInput(actorUserId, { email: "claimed@agora.test" }),
    organizationId,
    unitId,
    role: "TENANT",
  });
  const inviteIds = [pending.id, claimed.id];
  const membershipIds: string[] = [];
  const userIds: string[] = [actorUserId];

  try {
    const notFound = await repository.revokeInvite(
      randomUUID(),
      new Date(),
      actorUserId,
    );
    assert.equal(notFound, "not-found");

    const revokePending = await repository.revokeInvite(
      pending.id,
      new Date(),
      actorUserId,
    );
    assert.equal(revokePending, "revoked");

    const claim = makeClaimInput();
    userIds.push(claim.userId);
    await seedUser(database, claim.userId, claimed.email);
    const claimedResult = await repository.claimInvite({
      ...claim,
      tokenHash: claimed.tokenHash,
    });
    assert.equal(claimedResult.kind, "claimed");
    if (claimedResult.kind === "claimed") {
      membershipIds.push(claimedResult.membership.id);
    }

    const revokeClaimed = await repository.revokeInvite(
      claimed.id,
      new Date(),
      actorUserId,
    );
    assert.equal(revokeClaimed, "claimed");
  } finally {
    await cleanupInviteRows(
      database,
      inviteIds,
      membershipIds,
      organizationId,
      unitId,
      userIds,
    );
    await database.disconnect();
  }
});

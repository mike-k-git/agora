import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Pool } from "pg";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { createOrganizationRequestsRepository } from "../../src/modules/organization-requests/repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const pool = new Pool({ connectionString: databaseUrl });

async function seedRequestingUser(
  database: DatabaseClient,
  userId: string,
): Promise<void> {
  await database.prisma.user.create({ data: { id: userId } });
}

async function seedPendingRequest(
  database: DatabaseClient,
  requesterUserId: string,
  requestId: string,
): Promise<string> {
  const request = await database.prisma.organizationRequest.create({
    data: {
      id: requestId,
      requesterUserId,
      organizationName: "Atlas Tower",
      status: "PENDING",
    },
  });

  return request.id;
}

async function cleanupRows(
  database: DatabaseClient,
  requestIds: string[],
  requesterUserIds: string[],
  organizationIds: string[],
  adminIds: string[],
  reviewerUserIds: string[],
): Promise<void> {
  await database.prisma.organizationAdmin.deleteMany({
    where: { id: { in: adminIds } },
  });
  await database.prisma.organization.deleteMany({
    where: { id: { in: organizationIds } },
  });
  await database.prisma.organizationRequest.deleteMany({
    where: { id: { in: requestIds } },
  });
  await database.prisma.user.deleteMany({
    where: { id: { in: [...requesterUserIds, ...reviewerUserIds] } },
  });
  await database.prisma.superUser.deleteMany({
    where: { id: { in: reviewerUserIds } },
  });
}

test("reviewRequest approves one request and rejects another against Postgres", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationRequestsRepository(database.prisma);
  const now = new Date("2026-08-19T12:00:00.000Z");

  const requesterUserId = randomUUID();
  const secondRequesterUserId = randomUUID();
  const reviewerUserId = randomUUID();
  const organizationId = randomUUID();
  const adminId = randomUUID();
  const approvedRequestId = randomUUID();
  const rejectedRequestId = randomUUID();

  try {
    await seedRequestingUser(database, requesterUserId);
    await seedRequestingUser(database, secondRequesterUserId);
    await seedRequestingUser(database, reviewerUserId);

    const approvedRequest = await seedPendingRequest(database, requesterUserId, approvedRequestId);
    const rejectedRequest = await seedPendingRequest(database, secondRequesterUserId, rejectedRequestId);
    assert.equal(approvedRequest, approvedRequestId);
    assert.equal(rejectedRequest, rejectedRequestId);

    const approved = await repository.reviewRequest(approvedRequestId, {
      status: "APPROVED",
      reviewedByUserId: reviewerUserId,
      reviewedAt: now,
      rejectionReason: null,
      organizationId,
      adminId,
      createdAt: now,
      updatedAt: now,
    });

    assert.equal(approved.kind, "reviewed");
    if (approved.kind !== "reviewed") {
      return;
    }
    assert.equal(approved.request.status, "APPROVED");
    assert.equal(approved.request.reviewedByUserId, reviewerUserId);

    const organization = await database.prisma.organization.findUnique({
      where: { id: organizationId },
    });
    assert.ok(organization !== null);
    assert.equal(organization.name, "Atlas Tower");

    const admin = await database.prisma.organizationAdmin.findUnique({
      where: { id: adminId },
    });
    assert.ok(admin !== null);
    assert.equal(admin.userId, requesterUserId);

    const rejected = await repository.reviewRequest(rejectedRequestId, {
      status: "REJECTED",
      reviewedByUserId: reviewerUserId,
      reviewedAt: now,
      rejectionReason: "Address is incomplete.",
      organizationId: null,
      adminId: null,
      createdAt: now,
      updatedAt: now,
    });

    assert.equal(rejected.kind, "reviewed");
    if (rejected.kind !== "reviewed") {
      return;
    }
    assert.equal(rejected.request.status, "REJECTED");
    assert.equal(rejected.request.reviewedByUserId, reviewerUserId);
    assert.equal(rejected.request.rejectionReason, "Address is incomplete.");

    const approvedHistory = await repository.listForRequester(requesterUserId);
    assert.deepEqual(approvedHistory.map(({ id, status }) => ({ id, status })), [
      { id: approvedRequestId, status: "APPROVED" },
    ]);

    const rejectedHistory = await repository.listForRequester(secondRequesterUserId);
    assert.deepEqual(rejectedHistory.map(({ id, rejectionReason }) => ({ id, rejectionReason })), [
      { id: rejectedRequestId, rejectionReason: "Address is incomplete." },
    ]);
    assert.deepEqual(await repository.listForRequester(reviewerUserId), []);

    const organizationCount = await database.prisma.organization.count({
      where: { id: organizationId },
    });
    assert.equal(organizationCount, 1);
  } finally {
    await cleanupRows(
      database,
      [approvedRequestId, rejectedRequestId],
      [requesterUserId, secondRequesterUserId],
      [organizationId],
      [adminId],
      [reviewerUserId],
    );
    await database.disconnect();
  }
});

test("listForRequester returns the newest submission before an older rejection", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationRequestsRepository(database.prisma);
  const requesterUserId = randomUUID();
  const reviewerUserId = randomUUID();
  const firstId = randomUUID();
  const secondId = randomUUID();
  const firstCreatedAt = new Date("2026-08-19T12:00:00.000Z");
  const reviewedAt = new Date("2026-08-20T12:00:00.000Z");
  const secondCreatedAt = new Date("2026-08-21T12:00:00.000Z");

  try {
    await seedRequestingUser(database, requesterUserId);
    await seedRequestingUser(database, reviewerUserId);
    await repository.createRequest({
      id: firstId,
      requesterUserId,
      organizationName: "Atlas Tower",
      address: null,
      createdAt: firstCreatedAt,
      updatedAt: firstCreatedAt,
    });
    const rejection = await repository.reviewRequest(firstId, {
      status: "REJECTED",
      reviewedByUserId: reviewerUserId,
      reviewedAt,
      rejectionReason: "Address is incomplete.",
      organizationId: null,
      adminId: null,
      createdAt: reviewedAt,
      updatedAt: reviewedAt,
    });
    assert.equal(rejection.kind, "reviewed");

    await repository.createRequest({
      id: secondId,
      requesterUserId,
      organizationName: "Atlas Tower Annex",
      address: "12 Harbor Road",
      createdAt: secondCreatedAt,
      updatedAt: secondCreatedAt,
    });

    const requests = await repository.listForRequester(requesterUserId);
    assert.deepEqual(requests.map(({ id }) => id), [secondId, firstId]);
  } finally {
    await cleanupRows(database, [firstId, secondId], [requesterUserId], [], [], [reviewerUserId]);
    await database.disconnect();
  }
});

test("withdrawal and approval cannot both claim a pending request in Postgres", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationRequestsRepository(database.prisma);
  const requesterUserId = randomUUID();
  const reviewerUserId = randomUUID();
  const requestId = randomUUID();
  const organizationId = randomUUID();
  const adminId = randomUUID();
  const now = new Date();

  try {
    await seedRequestingUser(database, requesterUserId);
    await seedRequestingUser(database, reviewerUserId);
    await seedPendingRequest(database, requesterUserId, requestId);
    assert.equal(await repository.withdrawRequest(reviewerUserId, requestId), "not-found");

    const [withdrawal, approval] = await Promise.all([
      repository.withdrawRequest(requesterUserId, requestId),
      repository.reviewRequest(requestId, {
        status: "APPROVED",
        reviewedByUserId: reviewerUserId,
        reviewedAt: now,
        rejectionReason: null,
        organizationId,
        adminId,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    const withdrawn = withdrawal === "withdrawn";

    assert.equal(withdrawal, withdrawn ? "withdrawn" : "already-reviewed");
    assert.equal(approval.kind, withdrawn ? "not-found" : "reviewed");
    const own = await repository.listForRequester(requesterUserId);
    assert.deepEqual(own.map(({ status }) => status), withdrawn ? [] : ["APPROVED"]);
    assert.equal(await database.prisma.organization.count({ where: { id: organizationId } }), withdrawn ? 0 : 1);
    assert.equal(await database.prisma.organizationAdmin.count({ where: { id: adminId } }), withdrawn ? 0 : 1);
  } finally {
    await cleanupRows(database, [requestId], [requesterUserId], [organizationId], [adminId], [reviewerUserId]);
    await database.disconnect();
  }
});

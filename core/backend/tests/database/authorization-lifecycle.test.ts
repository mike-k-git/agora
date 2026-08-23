import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { InactiveUserError } from "../../src/modules/auth/user-lifecycle";
import { createOrganizationsRepository } from "../../src/modules/organizations/repository";
import { createOrganizationsService } from "../../src/modules/organizations/service";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

interface HeldAnonymization {
  backendPid: number;
  done: Promise<void>;
  release(): void;
}

async function waitForBlockedBackend(
  database: DatabaseClient,
  blockingBackendPid: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await database.prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::integer AS "count"
      FROM pg_stat_activity
      WHERE ${blockingBackendPid} = ANY(pg_blocking_pids(pid))
    `;

    if ((rows[0]?.count ?? 0) > 0) {
      return;
    }

    await delay(10);
  }

  throw new Error(`Expected work blocked by backend ${blockingBackendPid}`);
}

async function holdAnonymization(
  database: DatabaseClient,
  userId: string,
  anonymizedAt: Date,
): Promise<HeldAnonymization> {
  const acquired = Promise.withResolvers<number>();
  const released = Promise.withResolvers<void>();
  const done = database.prisma.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ backendPid: number }>>`
        SELECT pg_backend_pid()::integer AS "backendPid"
        FROM users
        WHERE id = ${userId}::uuid
        FOR UPDATE
      `;

      if (rows[0] === undefined) {
        throw new Error("The lifecycle test user was not found");
      }

      acquired.resolve(rows[0].backendPid);
      await transaction.user.update({
        where: { id: userId },
        data: {
          email: null,
          passwordHash: null,
          anonymizedAt,
          updatedAt: anonymizedAt,
        },
      });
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

test("an authorized admin mutation cannot commit after account erasure", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationsRepository(database.prisma);
  const organizations = createOrganizationsService({ repository });
  const userId = randomUUID();
  const organizationId = randomUUID();
  const adminId = randomUUID();
  const createdAt = new Date("2026-08-23T12:00:00.000Z");
  let erasure: HeldAnonymization | undefined;

  try {
    await database.prisma.user.create({
      data: {
        id: userId,
        email: `lifecycle-${userId}@example.com`,
        passwordHash: "$argon2id$fixture-hash",
      },
    });
    await database.prisma.organization.create({
      data: { id: organizationId, name: "Before", createdAt, updatedAt: createdAt },
    });
    await database.prisma.organizationAdmin.create({
      data: {
        id: adminId,
        userId,
        organizationId,
        createdAt,
      },
    });

    erasure = await holdAnonymization(
      database,
      userId,
      new Date("2026-08-23T12:01:00.000Z"),
    );

    const mutation = organizations.updateOrganization(userId, organizationId, {
      name: "After",
    });
    await waitForBlockedBackend(database, erasure.backendPid);
    erasure.release();

    await assert.rejects(mutation, (error: unknown) => {
      assert.ok(error instanceof InactiveUserError);
      return true;
    });
    await erasure.done;

    const organization = await database.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });
    assert.deepEqual(organization, { name: "Before" });
  } finally {
    erasure?.release();
    await erasure?.done.catch(() => {});
    await database.prisma.organizationAdmin.deleteMany({
      where: { id: adminId },
    });
    await database.prisma.organization.deleteMany({
      where: { id: organizationId },
    });
    await database.prisma.user.deleteMany({ where: { id: userId } });
    await database.disconnect();
  }
});

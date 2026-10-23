import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { renderPublicationMigration } from "../../prisma/publication-migration";
import { Pool } from "pg";

import { Prisma } from "../../src/generated/prisma/client";
import { createMotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { eligibleMotionMemberships } from "../../src/modules/motions/eligibility";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

async function fixture(run: (database: Awaited<ReturnType<typeof createPublicationTestDatabase>>, pool: Pool) => Promise<void>) {
  const database = await createPublicationTestDatabase();
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try { await run(database, pool); } finally { await pool.end(); await database.disconnect(); }
}

test("Prisma-deployed publication function contains the exact emitted shared-rule body", async () => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    const sql = await renderPublicationMigration();
    const expected = /CREATE FUNCTION publication_candidate\.recipients[\s\S]*?AS \$\$([\s\S]*?)\$\$;/u.exec(sql)?.[1];
    assert.ok(expected);
    const installed = await pool.query("SELECT prosrc FROM pg_proc WHERE oid = 'publication_candidate.recipients(uuid,timestamptz)'::regprocedure");
    assert.equal(installed.rows[0]?.prosrc, expected);
  } finally { await pool.end(); }
});

for (const voteType of ["OWNER_VOTING", "TENANT_VOTING"] as const) {
  test(`shared eligibility: ${voteType} publication notices and real roster freeze retain the same characterised rule`, async () => {
    await fixture(async (database, pool) => {
      const organizationId = randomUUID(), admin = randomUUID();
      await database.prisma.user.create({ data: { id: admin, email: `${admin}@example.test`, passwordHash: "synthetic" } });
      await database.prisma.organization.create({ data: { id: organizationId, name: "Shared eligibility" } });
      await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId, userId: admin } });
      const units = Array.from({ length: 8 }, () => randomUUID());
      await database.prisma.unit.createMany({ data: units.map((id, i) => ({ id, organizationId, number: String(i) })) });
      async function member(unit: number, type: "OWNER" | "TENANT", options: { erased?: boolean; ended?: boolean; future?: boolean; endsInFuture?: boolean; userId?: string } = {}) {
        const userId = options.userId ?? randomUUID(), id = randomUUID();
        if (!options.userId) await database.prisma.user.create({ data: { id: userId,
          email: options.erased ? null : `${userId}@example.test`, passwordHash: options.erased ? null : "synthetic",
          anonymizedAt: options.erased ? new Date("2020-01-01") : null } });
        await database.prisma.membership.create({ data: { id, userId, unitId: units[unit]!, organizationId, type,
          validTo: options.ended ? new Date("2000-01-01") : options.endsInFuture ? new Date("2100-01-01") : null,
          validFrom: options.future ? new Date("2100-01-01") : null } });
        return { id, userId, unitId: units[unit]! };
      }
      const coOwner = await member(0, "OWNER"), otherOwner = await member(0, "OWNER");
      const tenant1 = await member(0, "TENANT"), tenant2 = await member(0, "TENANT");
      const fallback = await member(1, "OWNER"); await member(1, "TENANT", { erased: true });
      // The partial unique index only covers valid_to IS NULL. A second tenure
      // ending in the future is simultaneously active for this same pair/type.
      const overlappingOwner = await member(1, "OWNER", { userId: fallback.userId, endsInFuture: true });
      const overlappingTenant = await member(0, "TENANT", { userId: tenant1.userId, endsInFuture: true });
      await member(2, "TENANT"); // Tenant-only unit is inactive.
      await member(3, "OWNER", { erased: true }); await member(3, "TENANT");
      const temporalFallback = await member(4, "OWNER");
      await member(4, "TENANT", { ended: true }); await member(4, "TENANT", { future: true });
      const multiUnit = await member(5, "OWNER", { userId: coOwner.userId });
      // Unit 6 is empty; unit 7 has only a future owner.
      await member(7, "OWNER", { future: true });
      const expected = voteType === "OWNER_VOTING"
        ? [coOwner, otherOwner, fallback, overlappingOwner, temporalFallback, multiUnit]
        : [tenant1, overlappingTenant, tenant2, fallback, overlappingOwner, temporalFallback, multiUnit];
      const opensAt = new Date(Date.now() + 3_600_000);
      const motion = await createMotionCatalogRepository(database.prisma).createDraft(admin, {
        organizationId, title: "Shared audience", description: "YES approves; NO retains the current situation.", voteType,
        quorumThreshold: "0.5000", passingThreshold: "0.5000", opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000),
      });
      assert.ok(motion);
      assert.equal((await createMotionPublicationRepository(database.prisma).publish(admin, motion.id))?.status, "PUBLISHED");
      const notices = (await pool.query("SELECT recipient_membership_id FROM notifications WHERE publication_motion_id = $1 ORDER BY 1", [motion.id])).rows;
      assert.deepEqual(notices.map((r) => r.recipient_membership_id), expected.map((r) => r.id).sort());
      assert.equal(notices.length, voteType === "OWNER_VOTING" ? 6 : 7, "notices retain every eligible tenure");
      assert.equal(await createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId: motion.id, frozenAt: opensAt }), "created");
      const roster = (await pool.query(`SELECT u.unit_id, a.user_id, u.weight::text FROM motion_roster_units u
        JOIN motion_roster_authorizations a ON a.roster_unit_id = u.id WHERE u.motion_id = $1 ORDER BY u.unit_id, a.user_id`, [motion.id])).rows;
      assert.deepEqual(roster.map((r) => `${r.unit_id}/${r.user_id}`), [...new Set(expected.map((r) => `${r.unitId}/${r.userId}`))].sort());
      assert.equal(roster.length, 5, "overlapping tenures do not duplicate roster authorization pairs");
      assert.ok(roster.every((r) => Number(r.weight) === 1));
      assert.equal(await createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId: motion.id, frozenAt: new Date("2200-01-01") }), "existing");
    });
  });
}

test("shared eligibility preserves native timestamp start/end equality and separate publication/freeze sample inputs", async () => {
  await fixture(async (database, pool) => {
    const organizationId = randomUUID(), unitId = randomUUID(), motionId = randomUUID();
    await database.prisma.organization.create({ data: { id: organizationId, name: "Precise shared rule" } });
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    const [owner, startingTenant, endingTenant] = Array.from({ length: 3 }, () => randomUUID()) as [string, string, string];
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const userId of [owner, startingTenant, endingTenant]) await database.prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: "synthetic" } });
    const boundary = "2030-01-01T00:00:00.000500Z";
    await pool.query(`INSERT INTO memberships(id,organization_id,unit_id,user_id,type,valid_from,valid_to) VALUES
      ($1,$4,$5,$6,'OWNER',NULL,NULL), ($2,$4,$5,$7,'TENANT',$9::timestamptz,NULL),
      ($3,$4,$5,$8,'TENANT',NULL,$9::timestamptz)`, [...ids, organizationId, unitId, owner, startingTenant, endingTenant, boundary]);
    await database.prisma.motion.create({ data: { id: motionId, organizationId, status: "DRAFT", voteType: "TENANT_VOTING" } });
    for (const [at, expected] of [["2030-01-01T00:00:00.000499Z", ids[2]], [boundary, ids[1]], ["2030-01-01T00:00:00.000501Z", ids[1]]] as const) {
      const direct = await database.prisma.$queryRaw<Array<{ membership_id: string }>>(eligibleMotionMemberships({ organizationId, voteType: "TENANT_VOTING", atTime: Prisma.sql`${at}::timestamptz` }));
      const fn = (await pool.query("SELECT membership_id FROM publication_candidate.recipients($1,$2::timestamptz)", [motionId, at])).rows;
      assert.deepEqual(direct.map((r) => r.membership_id), [expected]);
      assert.deepEqual(fn.map((r) => r.membership_id), [expected]);
    }
    // Distinct caller-supplied samples remain distinct; sharing policy does not
    // freeze publication's historical audience into a future roster.
    const later = await database.prisma.$queryRaw<Array<{ membership_id: string }>>(eligibleMotionMemberships({ organizationId, voteType: "OWNER_VOTING", atTime: new Date("2031-01-01") }));
    assert.deepEqual(later.map((r) => r.membership_id), [ids[0]]);
  });
});

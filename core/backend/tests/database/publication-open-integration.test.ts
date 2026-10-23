import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";

import { createMembershipsRepository } from "../../src/modules/memberships/repository";
import { createMotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createOpenDeliveryService } from "../../src/modules/motions/open-delivery";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createScheduledOpenService } from "../../src/modules/motions/scheduled-open";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

const receipt = "ab".repeat(32);
const logger = { info() {}, error() {} };
type VoteType = "OWNER_VOTING" | "TENANT_VOTING";

async function setup(voteType: VoteType) {
  const database = await createPublicationTestDatabase();
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try {
    const [admin, owner, tenant, organizationId, unitId] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
    for (const id of [admin, owner, tenant]) await database.prisma.user.create({ data: { id, email: `${id}@example.test` } });
    await database.prisma.organization.create({ data: { id: organizationId, name: "Combined publication / OPEN" } });
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId: admin, organizationId } });
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    const ownerMemberships: string[] = [];
    for (const [userId, type] of [[owner, "OWNER"], [tenant, "TENANT"]] as const) {
      for (const validTo of [null, new Date(Date.now() + 3_600_000)]) {
        const id = randomUUID();
        // Non-NULL starts make a missing/undefined scheduled sample observable;
        // NULL-bound memberships alone can accidentally mask that merge error.
        await database.prisma.membership.create({ data: { id, userId, type, organizationId, unitId,
          validFrom: new Date(Date.now() - 60_000), validTo } });
        if (type === "OWNER") ownerMemberships.push(id);
      }
    }
    async function publish() {
      const opensAt = new Date(Date.now() + 1_500);
      const draft = await createMotionCatalogRepository(database.prisma).createDraft(admin, {
        organizationId, title: "Combined ordinary motion", description: "YES approves; NO retains the current situation.",
        voteType, quorumThreshold: "0.5000", passingThreshold: "0.5000",
        opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000),
      });
      assert.ok(draft);
      assert.equal((await createMotionPublicationRepository(database.prisma).publish(admin, draft.id))?.status, "PUBLISHED");
      return draft.id;
    }
    const notices = async (motionId: string) => (await pool.query(
      "SELECT to_jsonb(n) value FROM notifications n WHERE publication_motion_id=$1 ORDER BY id", [motionId],
    )).rows;
    const due = (motionId: string) => pool.query(
      "SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT opens_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)", [motionId],
    );
    return { database, pool, admin, owner, tenant, organizationId, unitId, ownerMemberships, publish, notices, due };
  } catch (error) { await pool.end(); await database.disconnect(); throw error; }
}

async function fixture(voteType: VoteType, run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup(voteType);
  try { await run(f); } finally { await f.pool.end(); await f.database.disconnect(); }
}

for (const voteType of ["OWNER_VOTING", "TENANT_VOTING"] as const) {
  test(`combined ${voteType}: real publication, scheduled freeze and simulated VMS receipt preserve both evidence clocks`, async () => {
    await fixture(voteType, async (f) => {
      const motionId = await f.publish(), before = await f.notices(motionId);
      assert.equal(before.length, 2, "both eligible tenure notices are retained");
      assert.equal(await f.database.prisma.motionCommand.count(), 0);
      const repository = createMotionsRepository(f.database.prisma);
      assert.equal(await repository.prepareScheduledOpen(motionId), "skipped");
      await f.due(motionId);
      const scheduler = createScheduledOpenService({ repository, logger, enabled: true });
      try {
        assert.equal((await scheduler.runOnce()).created, 1);
        assert.equal((await scheduler.runOnce()).scanned, 0);
      } finally { await scheduler.stop(); }
      assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
      const command = await f.database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } });
      assert.equal(command.firstConfirmedAt, null); assert.equal(command.providerTxHash, null);
      let sends = 0;
      const worker = createOpenDeliveryService({ repository: createMotionDeliveryRepository(f.database.prisma), logger, enabled: true,
        client: { requestTimeoutMs: 100, async open(snapshot) {
          sends += 1;
          assert.equal(snapshot.motionId, motionId);
          assert.equal(snapshot.units.length, 1);
          assert.equal(snapshot.units[0]!.unitId, f.unitId);
          assert.deepEqual(snapshot.units[0]!.authorizations.map((a) => a.userId), [voteType === "OWNER_VOTING" ? f.owner : f.tenant]);
          return { kind: "success", txHash: receipt };
        } },
      });
      assert.equal((await worker.runOnce()).delivered, 1); assert.equal(sends, 1);
      assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "OPEN");
      const clocks = (await f.pool.query(`SELECT j.actor_user_id, j.changed_at < r.frozen_at AS published_before_freeze,
        c.first_confirmed_at >= r.frozen_at AS confirmed_after_freeze,
        c.first_confirmation_timely, c.first_confirmed_at < m.closes_at AS timely
        FROM motion_status_transitions j JOIN motions m ON m.id=j.motion_id
        JOIN motion_roster_snapshots r ON r.motion_id=m.id JOIN motion_commands c ON c.motion_id=m.id AND c.type='open'
        WHERE m.id=$1 AND j.publication_format=1`, [motionId])).rows[0];
      assert.deepEqual(clocks, { actor_user_id: f.admin, published_before_freeze: true, confirmed_after_freeze: true, first_confirmation_timely: true, timely: true });
      const history = await f.database.prisma.motionStatusTransition.findMany({ where: { motionId }, orderBy: { id: "asc" } });
      assert.deepEqual(history.map((j) => [j.previousStatus, j.newStatus, j.actorUserId, j.publicationFormat]),
        [["DRAFT", "PUBLISHED", f.admin, 1], ["PUBLISHED", "OPEN", null, null]]);
      assert.deepEqual(await f.notices(motionId), before);
      assert.equal(await f.database.prisma.motionCommand.count({ where: { type: { in: ["SEAL", "CANCEL"] } } }), 0);
    });
  });
}

test("combined publication audience remains historical while scheduled freeze samples a changed current audience", async () => {
  await fixture("OWNER_VOTING", async (f) => {
    const successor = randomUUID();
    await f.database.prisma.user.create({ data: { id: successor, email: `${successor}@example.test` } });
    await f.database.prisma.membership.create({ data: { id: randomUUID(), userId: successor, organizationId: f.organizationId, unitId: f.unitId, type: "OWNER" } });
    const motionId = await f.publish(), before = await f.notices(motionId);
    assert.equal(before.length, 3);
    const memberships = createMembershipsRepository(f.database.prisma);
    for (const id of f.ownerMemberships) assert.equal((await memberships.updateMembership(f.admin, id, { validTo: new Date(), updatedAt: new Date() })).kind, "updated");
    await f.due(motionId);
    assert.equal(await createMotionsRepository(f.database.prisma).prepareScheduledOpen(motionId), "created");
    const roster = await f.database.prisma.motionRosterAuthorization.findMany({ where: { rosterUnit: { motionId } } });
    assert.deepEqual(roster.map((a) => a.userId), [successor]);
    assert.deepEqual(await f.notices(motionId), before);
  });
});

test("combined durable CANCEL intent retains timely confirmation without OPEN promotion or rewriting publication evidence", async () => {
  await fixture("OWNER_VOTING", async (f) => {
    const motionId = await f.publish(), before = await f.notices(motionId);
    await f.due(motionId);
    assert.equal(await createMotionsRepository(f.database.prisma).prepareScheduledOpen(motionId), "created");
    const delivery = createMotionDeliveryRepository(f.database.prisma), [claim] = await delivery.claimPending(1, 120);
    assert.ok(claim); assert.equal(await delivery.beginDispatch(claim), true);
    // Internal admin-intent transaction, not acceptance of a public cancel API.
    await f.database.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM motions WHERE id=${motionId}::uuid FOR UPDATE`;
      await tx.motion.update({ where: { id: motionId }, data: { cancelReason: "Synthetic cancellation", cancelledAt: new Date(), cancelledByUserId: f.admin } });
      await tx.motionCommand.create({ data: { id: randomUUID(), motionId, type: "CANCEL", createdAt: new Date() } });
    });
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash: receipt }, 1)).applied, true);
    const command = await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: claim.commandId } });
    assert.equal(command.firstConfirmationTimely, true); assert.equal(command.providerTxHash, receipt);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    assert.equal(await f.database.prisma.motionStatusTransition.count({ where: { motionId } }), 1);
    assert.deepEqual(await f.notices(motionId), before);
    assert.equal((await f.database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "CANCEL" } })).status, "PENDING");
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId, type: "SEAL" } }), 0);
  });
});

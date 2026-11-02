import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { Pool } from "pg";

import { PUBLICATION_MIGRATION } from "../../prisma/publication-migration";
import { createDatabaseClient } from "../../src/database/prisma";
import { createMotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";

const CONFIRMATION_MIGRATION = "20261022160000_open_confirmation_and_operator_cancel";
const root = resolve(__dirname, "../../prisma/migrations");
const receipt = "ab".repeat(32);

for (const first of [PUBLICATION_MIGRATION, CONFIRMATION_MIGRATION]) {
  test(`populated upgrade: ${first === PUBLICATION_MIGRATION ? "publication before confirmation" : "confirmation before publication"} preserves existing evidence without reclassification`, async () => {
    const source = process.env.TEST_DATABASE_URL;
    if (!source || !new URL(source).pathname.endsWith("_test")) throw new Error("Disposable test database required");
    const adminUrl = new URL(source); adminUrl.pathname = "/postgres";
    const name = `combined_upgrade_${randomUUID().replaceAll("-", "")}_test`;
    const url = new URL(source); url.pathname = `/${name}`;
    const admin = new Pool({ connectionString: adminUrl.toString() });
    let pool: Pool | undefined, created = false;
    const database = createDatabaseClient(url.toString());
    try {
      await admin.query(`CREATE DATABASE "${name}"`); created = true;
      pool = new Pool({ connectionString: url.toString() });
      const install = async (entry: string) => pool!.query(await readFile(resolve(root, entry, "migration.sql"), "utf8"));
      for (const entry of (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
        if (entry < CONFIRMATION_MIGRATION) await install(entry);
      }
      await install(first);
      const [actor, organizationId, unitId, membershipId, motionId] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
      await database.prisma.user.create({ data: { id: actor, email: `${actor}@example.test` } });
      await database.prisma.organization.create({ data: { id: organizationId, name: "Upgrade order" } });
      await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId, userId: actor } });
      await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
      await database.prisma.membership.create({ data: { id: membershipId, organizationId, unitId, userId: actor, type: "OWNER" } });

      let knownMotionId = motionId;
      let notices: unknown[] = [];
      let commandId: string;
      let originalConfirmation: string | null = null;
      if (first === PUBLICATION_MIGRATION) {
        const opensAt = new Date(Date.now() + 3_600_000);
        const draft = await createMotionCatalogRepository(database.prisma).createDraft(actor, {
          organizationId, title: "Pre-confirmation publication", description: "YES approves; NO retains the current situation.",
          voteType: "OWNER_VOTING", quorumThreshold: "0.5000", passingThreshold: "0.5000",
          opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000),
        });
        assert.ok(draft); knownMotionId = draft.id;
        await createMotionPublicationRepository(database.prisma).publish(actor, knownMotionId);
        notices = (await pool.query("SELECT to_jsonb(n) value FROM notifications n ORDER BY id")).rows;
        // Old-schema OPEN receipt, before confirmation columns exist. Current
        // generated command selectors must not run against that historical DB.
        const rosterUnit = randomUUID(); commandId = randomUUID();
        const legacy = await pool.connect();
        try {
          await legacy.query("BEGIN");
          await legacy.query("INSERT INTO motion_roster_snapshots(motion_id,organization_id,passing_threshold,quorum_basis,quorum_threshold,frozen_at) VALUES($1,$2,0.5,'headcount',0.5,clock_timestamp())", [knownMotionId, organizationId]);
          await legacy.query("INSERT INTO motion_roster_units(id,motion_id,unit_id,weight) VALUES($1,$2,$3,1)", [rosterUnit, knownMotionId, unitId]);
          await legacy.query("INSERT INTO motion_roster_authorizations(id,roster_unit_id,user_id) VALUES($1,$2,$3)", [randomUUID(), rosterUnit, actor]);
          await legacy.query("INSERT INTO motion_commands(id,motion_id,type,status,created_at,completed_at,provider_tx_hash) VALUES($1,$2,'open','delivered',clock_timestamp(),clock_timestamp(),$3)", [commandId, knownMotionId, receipt]);
          await legacy.query("UPDATE motions SET status='OPEN' WHERE id=$1", [knownMotionId]);
          await legacy.query("COMMIT");
        } finally { await legacy.query("ROLLBACK"); legacy.release(); }
      } else {
        await pool.query("INSERT INTO motions(id,organization_id,status,vote_type,passing_threshold,quorum_threshold,opens_at,closes_at) VALUES($1,$2,'PUBLISHED','OWNER_VOTING',0.5,0.5,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour')", [knownMotionId, organizationId]);
        await createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId: knownMotionId, frozenAt: new Date() });
        const delivery = createMotionDeliveryRepository(database.prisma), [claim] = await delivery.claimPending(1, 120);
        assert.ok(claim); commandId = claim.commandId;
        assert.equal(await delivery.beginDispatch(claim), true);
        assert.equal((await delivery.applyResult(claim, { kind: "success", txHash: receipt }, 1)).applied, true);
        originalConfirmation = (await pool.query("SELECT first_confirmed_at::text value FROM motion_commands WHERE id=$1", [commandId])).rows[0].value;
        assert.ok(originalConfirmation);
      }
      const historyValue = first === PUBLICATION_MIGRATION ? "to_jsonb(j)" : "(to_jsonb(j)-'publication_format'-'publication_fence')";
      const history = (await pool.query(`SELECT ${historyValue} value FROM motion_status_transitions j ORDER BY id`)).rows;
      await install(first === PUBLICATION_MIGRATION ? CONFIRMATION_MIGRATION : PUBLICATION_MIGRATION);
      assert.deepEqual((await pool.query(`SELECT ${historyValue} value FROM motion_status_transitions j ORDER BY id`)).rows, history);
      assert.deepEqual((await pool.query("SELECT to_jsonb(n) value FROM notifications n ORDER BY id")).rows, notices);
      const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
      assert.equal(command.providerTxHash, receipt);
      assert.equal((await pool.query("SELECT first_confirmed_at::text value FROM motion_commands WHERE id=$1", [commandId])).rows[0].value, originalConfirmation);
      assert.equal(command.firstConfirmationTimely, first === CONFIRMATION_MIGRATION ? true : null);
      const publicationCount = await database.prisma.motionStatusTransition.count({ where: { motionId: knownMotionId, publicationFormat: 1 } });
      assert.equal(publicationCount, first === PUBLICATION_MIGRATION ? 1 : 0);
      if (first === PUBLICATION_MIGRATION) {
        const delivery = createMotionDeliveryRepository(database.prisma);
        await delivery.requeueTerminal(commandId);
        const [claim] = await delivery.claimPending(1, 120); assert.ok(claim);
        assert.equal(await delivery.beginDispatch(claim), true);
        assert.equal((await delivery.applyResult(claim, { kind: "success", txHash: receipt }, 1)).errorCode, "unknown_open_confirmation");
        assert.equal((await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } })).firstConfirmedAt, null);
      }
    } finally {
      await database.disconnect(); await pool?.end();
      try { if (created) await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
    }
  });
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool, type PoolClient } from "pg";
import { createDatabaseClient } from "../../src/database/prisma";
import { createFencedOutbox } from "../../src/modules/delivery/outbox";
import { createRecoveryRepository } from "../../src/modules/delivery/recovery-repository";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionCancellationRepository } from "../../src/modules/motions/operator-cancellation";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { publicationCandidateSql } from "../helpers/publication-sql";

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test")) throw new Error("Isolated test database required");
const testUrl = url;
const receipt = "ab".repeat(32), actor = { uid: 1000, gid: 1000 };
async function fixture(callback: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>, installLatest=true, closesInSeconds=2) {
  const f = await setup(installLatest, closesInSeconds);
  try { await callback(f); } finally {
    try {
      if (installLatest) {
        const guards = ["motions_publication_content_guard", "notifications_publication_guard", "publication_complete_at_commit",
          "motion_commands_confirmation_write_once", "motions_confirmed_deadline_write_once", "motion_cancellation_requests_immutable", "delivery_attempts_stop_guard"];
        assert.equal((await f.pool.query("SELECT count(*)::int count FROM pg_trigger WHERE tgname=ANY($1::text[]) AND NOT tgisinternal AND tgenabled='O'", [guards])).rows[0].count, guards.length);
      }
    } finally {
      await f.database.disconnect(); await f.pool.end();
      try { await f.admin.query(`DROP DATABASE "${f.name}"`); } finally { await f.admin.end(); }
    }
  }
}
async function setup(installLatest=true, closesInSeconds=2) {
  const adminUrl = new URL(testUrl); adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString() });
  const name = `confirmation_${randomUUID().replaceAll("-", "")}_test`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const dbUrl = new URL(testUrl); dbUrl.pathname = `/${name}`;
  const pool = new Pool({ connectionString: dbUrl.toString() });
  const database = createDatabaseClient(dbUrl.toString());
  const root = resolve(__dirname, "../../prisma/migrations");
  for (const entry of (await readdir(root)).sort()) {
    // Historical confirmation-migration probes retain their exact old baseline;
    // runtime cases seed legacy rows, then install publication below.
    if (entry > "20261022160000_open_confirmation_and_operator_cancel") continue;
    if(!installLatest&&entry==="20261022160000_open_confirmation_and_operator_cancel") continue;
    if (entry !== "migration_lock.toml") await pool.query(await readFile(resolve(root, entry, "migration.sql"), "utf8"));
  }
  const organizationId = randomUUID(), motionId = randomUUID();
  await database.prisma.organization.create({ data: { id: organizationId, name: "Confirmation" } });
  const userId=randomUUID(), unitId=randomUUID();
  await database.prisma.user.create({data:{id:userId,email:`${userId}@example.test`}});
  await database.prisma.unit.create({data:{id:unitId,organizationId,number:"1"}});
  await database.prisma.membership.create({data:{id:randomUUID(),organizationId,unitId,userId,type:"OWNER"}});
  await pool.query(`INSERT INTO motions(id,organization_id,status,vote_type,passing_threshold,quorum_threshold,opens_at,closes_at)
     VALUES ($1,$2,'PUBLISHED','OWNER_VOTING',0.5,0.5,clock_timestamp()-interval '1 hour',clock_timestamp()+$3*interval '1 second')`, [motionId,organizationId,closesInSeconds]);
  if (installLatest) await pool.query(await publicationCandidateSql());
  const delivery = createMotionDeliveryRepository(database.prisma);
  const cancellation = createMotionCancellationRepository(database.prisma);
  const preparation = createMotionsRepository(database.prisma);
  const prepare = async () => {
    // The explicit freeze API also schedules nextAttemptAt at frozenAt. Sample
    // the DB clock so host/VM skew cannot make the fixture's new job not yet due.
    const frozenAt=(await pool.query("SELECT date_trunc('milliseconds',clock_timestamp()) AS frozen_at")).rows[0].frozen_at as Date;
    await preparation.freezeRosterAndEnqueueOpen({ motionId, frozenAt });
    return (await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } })).id;
  };
  // Publication makes the stored deadline immutable. Cross the real DB clock,
  // never rewrite a published deadline or disable a guard to accelerate a test.
  const expire = () => pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)", [motionId]);
  const request = async () => ({ motionId, requestId: randomUUID(), expectedFence: (await cancellation.inspect(motionId)).fence, reasonCode: "voting_never_opened" as const });
  return { database, pool, admin, name, motionId, delivery, cancellation, preparation, prepare, expire, request };
}
async function waiting(pool: Pool, blocker: PoolClient) {
  const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  for (let i=0;i<100;i++) {
    if ((await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])).rows[0].waiting) return;
    await delay(10);
  }
  throw new Error("Expected lock wait");
}

test("E1: real timely/late completion persists receipt and write-once evidence without late OPEN/SEAL", async () => {
  for (const late of [false,true]) await fixture(async (f) => {
    const id = await f.prepare(); const [claim] = await f.delivery.claimPending(1,120);
    assert.equal(await f.delivery.beginDispatch(claim!),true);
    if(late) await f.expire();
    assert.equal((await f.delivery.applyResult(claim!,{kind:"success",txHash:receipt},1)).applied,true);
    const command = await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}});
    assert.equal(command.providerTxHash,receipt); assert.ok(command.firstConfirmedAt);
    assert.equal(command.firstConfirmationTimely,!late);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,late?"PUBLISHED":"OPEN");
    assert.equal(await f.database.prisma.motionStatusTransition.count({where:{motionId:f.motionId}}),late?0:1);
    assert.equal(await f.database.prisma.motionCommand.count({where:{motionId:f.motionId,type:"SEAL"}}),0);
    await assert.rejects(f.database.prisma.motionCommand.update({where:{id},data:{firstConfirmationTimely:late}}));
    await assert.rejects(f.database.prisma.motionCommand.update({where:{id},data:{firstConfirmedAt:null}}));
    await assert.rejects(f.pool.query("UPDATE motions SET closes_at=closes_at+interval '1 second' WHERE id=$1",[f.motionId]),
      { code: "55000", message: "confirmed OPEN deadline is immutable" });
  });
});

test("E1: production SQL predicate preserves microseconds; equality and one microsecond after are late",async()=>{
  await fixture(async f=>{
    const result=await f.pool.query(`SELECT open_confirmation_is_timely('2026-10-22 12:00:00.123455Z','2026-10-22 12:00:00.123456Z') AS before,
      open_confirmation_is_timely('2026-10-22 12:00:00.123456Z','2026-10-22 12:00:00.123456Z') AS equal,
      open_confirmation_is_timely('2026-10-22 12:00:00.123457Z','2026-10-22 12:00:00.123456Z') AS after`);
    assert.deepEqual(result.rows[0],{before:true,equal:false,after:false});
  });
});

for (const locked of ["motion","command","attempt"] as const) test(`E2: receipt waits past close behind ${locked} lock`,async()=>{
  await fixture(async f=>{
    const id=await f.prepare(); const [claim]=await f.delivery.claimPending(1,120); await f.delivery.beginDispatch(claim!);
    const blocker=await f.pool.connect(); let result:ReturnType<typeof f.delivery.applyResult>|undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query(`SELECT id FROM ${locked==="motion"?"motions":locked==="command"?"motion_commands":"delivery_attempts"} WHERE id=$1 FOR UPDATE`,[locked==="motion"?f.motionId:locked==="command"?id:claim!.leaseToken]);
      result=f.delivery.applyResult(claim!,{kind:"success",txHash:receipt},1); void result.catch(()=>{});
      await waiting(f.pool,blocker);
      await blocker.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)",[f.motionId]);
      await blocker.query("COMMIT"); assert.equal((await result).applied,true);
      assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}})).firstConfirmationTimely,false);
      assert.equal(await f.database.prisma.motionStatusTransition.count(),0);
    } finally {await blocker.query("ROLLBACK"); await result?.catch(()=>{});blocker.release();}
  });
});

test("E3: timely acceptance followed by post-close commit retains normal-close classification",async()=>{
  await fixture(async f=>{
    const id=await f.prepare(); const [claim]=await f.delivery.claimPending(1,120); await f.delivery.beginDispatch(claim!);
    await f.pool.query(`CREATE FUNCTION test_commit_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF OLD.first_confirmed_at IS NULL AND NEW.first_confirmed_at IS NOT NULL THEN
        PERFORM pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=NEW.motion_id)-clock_timestamp()))+0.02);
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_commit_delay BEFORE UPDATE ON motion_commands FOR EACH ROW EXECUTE FUNCTION test_commit_delay()`);
    assert.equal((await f.delivery.applyResult(claim!,{kind:"success",txHash:receipt},1)).applied,true);
    const evidence=(await f.pool.query("SELECT first_confirmed_at < closes_at AS timely, clock_timestamp() > closes_at AS overdue FROM motion_commands JOIN motions ON motion_id=motions.id WHERE motion_commands.id=$1",[id])).rows[0];
    assert.deepEqual(evidence,{timely:true,overdue:true});
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}})).firstConfirmationTimely,true);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"OPEN");
    const original=(await f.pool.query("SELECT first_confirmed_at::text AS time FROM motion_commands WHERE id=$1",[id])).rows[0].time;
    await f.delivery.requeueTerminal(id);
    const [replay]=await f.delivery.claimPending(1,120);await f.delivery.beginDispatch(replay!);
    assert.equal((await f.delivery.applyResult(replay!,{kind:"success",txHash:receipt},1)).applied,true);
    assert.equal((await f.pool.query("SELECT first_confirmed_at::text AS time FROM motion_commands WHERE id=$1",[id])).rows[0].time,original);
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}})).firstConfirmationTimely,true);
    assert.equal(await f.database.prisma.motionStatusTransition.count(),1);
  });
});

for (const prepared of [false,true]) test(`operator cancel before close is refused (${prepared?"prepared OPEN":"jobless"})`,async()=>{
  await fixture(async f=>{
    if(prepared) await f.prepare();
    const state=async()=> (await f.pool.query(`SELECT
      (SELECT to_jsonb(m) FROM motions m WHERE id=$1) AS motion,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM motion_commands c WHERE motion_id=$1) AS commands,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM motion_status_transitions j WHERE motion_id=$1) AS journal,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM motion_cancellation_requests r WHERE motion_id=$1) AS intent`,[f.motionId])).rows[0];
    const before=await state(), request=await f.request();
    assert.equal((await f.cancellation.inspect(f.motionId)).expired,false);
    await assert.rejects(f.cancellation.cancel(request,actor),{code:"state_changed"});
    assert.equal(await f.database.prisma.motionCancellationRequest.count(),0);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"PUBLISHED");
    assert.deepEqual(await state(),before,"refusal preserves motion, command, journal and stop-intent evidence");
    assert.equal((await f.pool.query("SELECT clock_timestamp()<closes_at AS before_close FROM motions WHERE id=$1",[f.motionId])).rows[0].before_close,true);
  // Give these refusal-only cases headroom without changing an already-published
  // schedule or weakening guards. Other historical deadline fixtures stay at 2s.
  },true,60);
});

test("E9: jobless expired motion cancels locally, journals NULL actor, keeps admin metadata NULL",async()=>{
  await fixture(async f=>{
    await f.expire(); const result=await f.cancellation.cancel(await f.request(),actor);
    assert.equal(result.route,"local");
    assert.equal(await f.database.prisma.motionCommand.count(),0);
    assert.equal(await f.database.prisma.motionRosterSnapshot.count(),0);
    const m=await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}});
    assert.equal(m.status,"CANCELLED_BY_ADMIN"); assert.equal(m.cancelReason,null); assert.equal(m.cancelledAt,null); assert.equal(m.cancelledByUserId,null);
    const journal=await f.database.prisma.motionStatusTransition.findFirstOrThrow(); assert.equal(journal.actorUserId,null);
    assert.equal(await f.preparation.prepareScheduledOpen(f.motionId),"skipped");
  });
});

for(const cancelFirst of [true,false]) test(`E9: concurrent preparation and local abort, ${cancelFirst?"abort":"preparation"} obtains motion lock first`,async()=>{
  await fixture(async f=>{
    await f.expire();const request=await f.request();const blocker=await f.pool.connect();
    let first:Promise<unknown>|undefined,second:Promise<unknown>|undefined;
    try {
      await blocker.query("BEGIN");await blocker.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE",[f.motionId]);
      first=cancelFirst?f.cancellation.cancel(request,actor):f.prepare();void first.catch(()=>{});
      await waiting(f.pool,blocker);
      second=cancelFirst?f.prepare():f.cancellation.cancel(request,actor);void second.catch(()=>{});
      await blocker.query("COMMIT");const results=await Promise.allSettled([first,second]);
      assert.equal(results[0]!.status,"fulfilled");assert.equal(results[1]!.status,"rejected");
      if(!cancelFirst) assert.equal((await f.cancellation.cancel(await f.request(),actor)).route,"local");
      assert.equal(await f.database.prisma.motionRosterSnapshot.count(),cancelFirst?0:1);
      assert.equal(await f.database.prisma.motionCommand.count(),cancelFirst?0:1);
      assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"CANCELLED_BY_ADMIN");
    } finally {await blocker.query("ROLLBACK");await Promise.allSettled([first,second]);blocker.release();}
  });
});

test("E10: claimed but never-dispatched OPEN locally aborts and permanently fences old/new sends",async()=>{
  await fixture(async f=>{
    const id=await f.prepare(); const [claim]=await f.delivery.claimPending(1,120); await f.expire();
    assert.equal((await f.cancellation.cancel(await f.request(),actor)).route,"local");
    assert.equal(await f.delivery.beginDispatch(claim!),false);
    assert.equal(await createFencedOutbox(f.database.prisma,"motion").beginDispatch(id,claim!.leaseToken),false);
    await assert.rejects(f.database.prisma.$executeRaw`UPDATE delivery_attempts SET state='dispatching',dispatch_started_at=clock_timestamp() WHERE id=${claim!.leaseToken}::uuid`);
    assert.equal(await f.database.prisma.motionRosterSnapshot.count(),1);
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}})).status,"PENDING");
    assert.deepEqual(await f.delivery.claimPending(1,120),[]);
    await assert.rejects(f.database.prisma.motionCancellationRequest.deleteMany());
  });
});

test("E10: any previous dispatch (including observed failure) queues CANCEL, never pretends remote completion",async()=>{
  await fixture(async f=>{
    const id=await f.prepare(); const [claim]=await f.delivery.claimPending(1,120); await f.delivery.beginDispatch(claim!);
    await f.delivery.applyResult(claim!,{kind:"retry-or-cancel",errorCode:"anchor_insufficient_funds"},1);
    await f.expire(); assert.equal((await f.cancellation.cancel(await f.request(),actor)).route,"remote");
    const cancel=await f.database.prisma.motionCommand.findFirstOrThrow({where:{type:"CANCEL"}});
    assert.equal(cancel.status,"PENDING");assert.equal(cancel.attemptCount,0);assert.equal(cancel.completedAt,null);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"PUBLISHED");
    assert.equal(await f.database.prisma.motionStatusTransition.count(),0);
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}})).providerTxHash,null);
  });
});

for (const cancelFirst of [true,false]) test(`E10: real dispatch/abort race, ${cancelFirst?"abort":"dispatch"} holds the command first`,async()=>{
  await fixture(async f=>{
    const id=await f.prepare();const [claim]=await f.delivery.claimPending(1,120);await f.expire();const request=await f.request();
    const blocker=await f.pool.connect();let first:Promise<unknown>|undefined,second:Promise<unknown>|undefined;
    try {
      await blocker.query("BEGIN");await blocker.query("SELECT id FROM motion_commands WHERE id=$1 FOR UPDATE",[id]);
      first=cancelFirst?f.cancellation.cancel(request,actor):f.delivery.beginDispatch(claim!);void first.catch(()=>{});
      await waiting(f.pool,blocker);
      second=cancelFirst?f.delivery.beginDispatch(claim!):f.cancellation.cancel(request,actor);void second.catch(()=>{});
      await blocker.query("COMMIT");const results=await Promise.allSettled([first,second]);
      assert.equal(results[0]!.status,"fulfilled");
      if(cancelFirst) {
        assert.deepEqual(results[1],{status:"fulfilled",value:false});
        assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"CANCELLED_BY_ADMIN");
      } else {
        assert.equal(results[1]!.status,"rejected");
        assert.equal((await f.cancellation.cancel(await f.request(),actor)).route,"remote");
      }
    } finally {await blocker.query("ROLLBACK");await Promise.allSettled([first,second]);blocker.release();}
  });
});

test("late success already in flight retains receipt after operator intent without promoting voting",async()=>{
  await fixture(async f=>{
    const id=await f.prepare();const [claim]=await f.delivery.claimPending(1,120);await f.delivery.beginDispatch(claim!);await f.expire();
    const request=await f.request();assert.equal((await f.cancellation.cancel(request,actor)).route,"remote");
    assert.equal((await f.delivery.applyResult(claim!,{kind:"success",txHash:receipt},1)).applied,true);
    const c=await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}});
    assert.equal(c.providerTxHash,receipt);assert.equal(c.firstConfirmationTimely,false);
    assert.equal(await f.database.prisma.motionStatusTransition.count(),0);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"PUBLISHED");
    assert.equal((await f.cancellation.cancel(request,actor)).alreadyApplied,true);
    assert.equal(await f.database.prisma.motionCommand.count({where:{type:"CANCEL"}}),1);
  });
});

test("E12: concurrent identical request applies once; conflicting actor/fence/motion and cross-family reuse refuse",async()=>{
  await fixture(async f=>{
    await f.expire();const request=await f.request();
    const results=await Promise.all([f.cancellation.cancel(request,actor),f.cancellation.cancel(request,actor)]);
    assert.deepEqual(results.map(r=>r.alreadyApplied).sort(),[false,true]);
    assert.equal(await f.database.prisma.motionStatusTransition.count(),1);
    for(const change of [{expectedFence:"0".repeat(64)},{motionId:randomUUID()}]) await assert.rejects(f.cancellation.cancel({...request,...change},actor),{code:"request_conflict"});
    await assert.rejects(f.cancellation.cancel(request,{...actor,uid:1001}),{code:"request_conflict"});
    await assert.rejects(createRecoveryRepository(f.database.prisma).recover({kind:"open",jobId:randomUUID(),requestId:request.requestId,action:"requeue",expectedStatus:"blocked",expectedAttemptCount:0,reasonCode:"provider_recovered"},actor),{code:"request_conflict"});
    assert.equal(await f.database.prisma.motionCancellationRequest.count(),1);
  });
});

test("stale inspection and audit failure roll back without fabricated cancellation or partial intent",async()=>{
  await fixture(async f=>{
    await f.prepare();await f.expire();const request=await f.request();
    await f.delivery.claimPending(1,120);
    await assert.rejects(f.cancellation.cancel(request,actor),{code:"state_changed"});
    await f.pool.query(`CREATE FUNCTION test_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$;
      CREATE TRIGGER test_audit_failure BEFORE INSERT ON motion_cancellation_requests FOR EACH ROW EXECUTE FUNCTION test_audit_failure()`);
    await assert.rejects(f.cancellation.cancel(await f.request(),actor));
    assert.equal(await f.database.prisma.motionCancellationRequest.count(),0);
    assert.equal(await f.database.prisma.motionStatusTransition.count(),0);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({where:{id:f.motionId}})).status,"PUBLISHED");
  });
});

test("E12: existing job-recovery request also prevents motion-cancellation reuse of that UUID",async()=>{
  await fixture(async f=>{
    const id=await f.prepare();const [claim]=await f.delivery.claimPending(1,120);await f.delivery.beginDispatch(claim!);
    await f.delivery.applyResult(claim!,{kind:"operator",errorCode:"http_500"},1);
    const requestId=randomUUID();
    await createRecoveryRepository(f.database.prisma).recover({kind:"open",jobId:id,requestId,action:"requeue",expectedStatus:"blocked",expectedAttemptCount:1,reasonCode:"provider_recovered"},actor);
    await f.expire();await assert.rejects(f.cancellation.cancel({...await f.request(),requestId},actor),{code:"request_conflict"});
    assert.equal(await f.database.prisma.motionCancellationRequest.count(),0);
  });
});

test("confirmation migration is atomic and leaves existing receipts/history unclassified on upgrade",async()=>{
  await fixture(async f=>{
    const id=randomUUID();
    const sql=await readFile(resolve(__dirname,"../../prisma/migrations/20261022160000_open_confirmation_and_operator_cancel/migration.sql"),"utf8");
    const installer=await f.pool.connect();
    try {
      await installer.query("BEGIN");
      await installer.query("INSERT INTO motion_roster_snapshots(motion_id,organization_id,passing_threshold,quorum_basis,quorum_threshold,frozen_at) SELECT id,organization_id,0.5,'headcount',0.5,clock_timestamp() FROM motions WHERE id=$1",[f.motionId]);
      const rosterUnit=randomUUID();
      await installer.query("INSERT INTO motion_roster_units(id,motion_id,unit_id,weight) SELECT $1,$2,u.id,1 FROM units u JOIN motions m ON m.organization_id=u.organization_id WHERE m.id=$2",[rosterUnit,f.motionId]);
      await installer.query("INSERT INTO motion_roster_authorizations(id,roster_unit_id,user_id) SELECT gen_random_uuid(),$1,ms.user_id FROM memberships ms JOIN motions m ON m.organization_id=ms.organization_id WHERE m.id=$2",[rosterUnit,f.motionId]);
      await installer.query("INSERT INTO motion_commands(id,motion_id,type,status,created_at,completed_at,provider_tx_hash) VALUES ($1,$2,'open','delivered',clock_timestamp(),clock_timestamp(),$3)",[id,f.motionId,receipt]);
      await installer.query("COMMIT");
      await assert.rejects(installer.query(sql.replace("COMMIT;","SELECT * FROM test_missing_confirmation_table; COMMIT;")));
      await installer.query("ROLLBACK");
      assert.equal((await installer.query("SELECT to_regclass('motion_cancellation_requests') AS name")).rows[0].name,null);
      assert.equal((await installer.query("SELECT count(*)::int AS count FROM information_schema.columns WHERE table_name='motion_commands' AND column_name='first_confirmed_at'")).rows[0].count,0);
      await installer.query(sql);
      const command=await f.database.prisma.motionCommand.findUniqueOrThrow({where:{id}});
      assert.equal(command.firstConfirmedAt,null);assert.equal(command.firstConfirmationTimely,null);assert.equal(command.providerTxHash,receipt);
      assert.equal(await f.database.prisma.motionStatusTransition.count(),0);
      await f.expire();await assert.rejects(f.cancellation.cancel(await f.request(),actor),{code:"state_changed"});
    } finally {await installer.query("ROLLBACK");installer.release();}
  },false);
});

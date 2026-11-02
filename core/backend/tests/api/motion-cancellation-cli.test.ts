import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { runRecoveryCli } from "../../src/modules/delivery/recovery-cli";
import type { RecoveryRepository } from "../../src/modules/delivery/recovery";

test("cancel-motion validates before connecting and never echoes invalid input",async()=>{
  for(const args of [
    ["cancel-motion","--id","secret"],
    ["cancel-motion","--id",randomUUID(),"--expected-fence","secret"],
    ["inspect-motion","--id",randomUUID(),"--force"],
    ["cancel-motion","--id",randomUUID(),"--id",randomUUID()],
  ]) {
    let output="";
    const code=await runRecoveryCli(args,{
      connect(){throw new Error("must not connect");},executionContext(){throw new Error("must not get actor");},
      stdout(text){output+=text;},stderr(text){output+=text;},
    });
    assert.equal(code,2);assert.deepEqual(JSON.parse(output),{ok:false,error:"invalid_arguments"});
    assert.ok(!output.includes("secret"));
  }
});

test("cancel-motion uses trusted execution identity, passes the inspection fence, disconnects and emits metadata only",async()=>{
  const id=randomUUID(),requestId=randomUUID(),fence="a".repeat(64);
  let disconnected=false,output="",called=false;
  const code=await runRecoveryCli(["cancel-motion","--id",id,"--request-id",requestId,"--expected-fence",fence,"--reason-code","voting_never_opened"],{
    executionContext:()=>({uid:123,gid:456}),
    connect:()=>({repository:{} as RecoveryRepository,motionCancellation:{
      async inspect(){throw new Error("not inspect");},
      async cancel(request,actor){
        called=true;assert.deepEqual(actor,{uid:123,gid:456});
        assert.deepEqual(request,{motionId:id,requestId,expectedFence:fence,reasonCode:"voting_never_opened"});
        return {motionId:id,requestId,route:"local",alreadyApplied:false};
      },
    },async disconnect(){disconnected=true;}}),
    stdout(text){output+=text;},stderr(text){output+=text;},
  });
  assert.equal(code,0);assert.ok(called&&disconnected);
  assert.deepEqual(JSON.parse(output),{ok:true,result:{motionId:id,requestId,route:"local",alreadyApplied:false}});
});

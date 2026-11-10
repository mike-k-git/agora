import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { jwtVerify } from "jose";
import { decisionSubjectWord } from "../../src/modules/motions/decision-crypto";
import { makeTally, resign, testContract, testWriter } from "./decision-verifier-fixture";
import type { votingKeys } from "./voting-profile";

/** Contract-shaped HTTP/RPC fixture, not a real VMS or blockchain deployment. */
export async function votingProvider(motionId: string, unitId: string, userId: string, keys: ReturnType<typeof votingKeys>) {
  const events: string[] = [], errors: unknown[] = [], seen: string[] = [];
  let receiptHold: { entered: ReturnType<typeof Promise.withResolvers<void>>; release: ReturnType<typeof Promise.withResolvers<void>> } | undefined;
  const sealTx = "ab".repeat(32), salt = "22".repeat(32);
  let choice: "yes" | "no" | null = null, sealed = false;
  const context = { motionId, sealTxHash: sealTx, threshold: "0.5000", quorumBasis: "headcount" as const,
    quorumThreshold: "0.5000", units: [{ unitId, weight: "1.0000" }] };
  const tally = makeTally(context);
  const hash = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
  const leaf = (vote: string) => hash(Buffer.from([0]), Buffer.from(motionId),
    hash(Buffer.from(unitId), Buffer.from(salt, "hex")), Buffer.from(vote + "1.0000")).toString("hex");
  let block = { number: "0x2a", hash: "0x" + "34".repeat(32), timestamp: "0x1" };
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString();
      const url = new URL(req.url!, "http://fixture.invalid"); seen.push(url.pathname);
      let body: unknown, status = 200;
      if (url.pathname === "/rpc") {
        assert.ok(sealed); assert.equal(req.method, "POST");
        const rpc = JSON.parse(text); let result: unknown;
        if (rpc.method === "eth_chainId") result = "0x7a69";
        else if (rpc.method === "eth_getBlockByNumber") result = block;
        else {
          assert.equal(rpc.method, "eth_call"); assert.equal(rpc.params[0].to, testContract);
          assert.equal(rpc.params[1], block.number);
          if (rpc.params[0].data === "0x453a2abc") result = "0x" + "0".repeat(24) + testWriter.slice(2);
          else {
            const prefix = "0x4a50fef1" + decisionSubjectWord(motionId);
            assert.ok(rpc.params[0].data.startsWith(prefix));
            result = "0x" + (rpc.params[0].data === prefix + "1".padStart(64, "0") ? tally.signed_decision.primitive : tally.roster_root);
          }
        }
        body = { jsonrpc: "2.0", id: rpc.id, result };
      } else {
        const ballot = url.pathname.endsWith("/ballots") || url.pathname.endsWith(`/ballots/${unitId}`);
        const token = req.headers.authorization?.replace(/^Bearer /u, ""); assert.ok(token);
        const jwt = await jwtVerify(token, ballot ? keys.user.publicKey : keys.service.publicKey, {
          algorithms: ["ES256"], issuer: "core", audience: ballot ? "cast-withdraw" : "open-seal", clockTolerance: ballot ? 30 : 0,
        });
        assert.equal(jwt.payload.sub, ballot ? userId : "core");
        assert.equal(jwt.protectedHeader.typ, ballot ? "voting-user+jwt" : "voting-service+jwt");
        if (url.pathname === "/motions/open") {
          assert.equal(req.method, "POST"); const open = JSON.parse(text);
          assert.equal(open.id, motionId); assert.deepEqual(open.roster, [{ user_id: userId, unit_id: unitId, weight: "1.0000" }]);
          events.push("open"); body = { tx_hash: "cd".repeat(32) };
        } else if (ballot) {
          if (req.method === "DELETE") { assert.equal(text, ""); choice = null; events.push("withdraw"); status = 204; }
          else {
            assert.equal(req.method, "POST"); const vote = JSON.parse(text); assert.equal(vote.unit_id, unitId);
            assert.ok(vote.choice === "yes" || vote.choice === "no"); choice = vote.choice;
            events.push(`cast-${choice}`); status = 201;
            body = { motion_id: motionId, unit_id: unitId, choice, salt, leaf_hash: leaf(choice!) };
          }
        } else if (url.pathname.endsWith("/seal")) {
          assert.equal(req.method, "POST"); assert.equal(text, ""); assert.equal(choice, "yes");
          tally.tally_yes = "1.0000"; tally.tally_no = "0.0000"; tally.leaf_count = 1;
          tally.sealed_root = leaf("yes"); tally.outcome = "passed"; tally.quorum_met = true;
          tally.sealed_at = new Date().toISOString().replace(/Z$/u, "000Z");
          resign(tally); sealed = true;
          block = { ...block, timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16) };
          events.push("seal"); body = { tx_hash: sealTx };
        } else if (url.pathname.endsWith("/tally")) {
          assert.ok(sealed); assert.equal(req.method, "GET"); events.push("tally"); body = tally;
        } else {
          assert.equal(url.pathname, `/motions/${motionId}/receipt/${unitId}`); assert.ok(sealed); assert.equal(req.method, "GET");
          events.push("receipt");
          if (receiptHold) { receiptHold.entered.resolve(); await receiptHold.release.promise; }
          body = { motion_id: motionId, unit_id: unitId, choice: "yes", weight: "1.0000", salt,
            leaf_index: 0, leaf_count: 1, merkle_path: [], signed_decision: tally.signed_decision,
            sealed_root: tally.sealed_root, roster_root: tally.roster_root, threshold: "0.5000",
            quorum_basis: "headcount", quorum_threshold: "0.5000", tally_yes: "1.0000", tally_no: "0.0000",
            quorum_met: true, outcome: "passed" };
        }
      }
      if (status === 204) { res.writeHead(204); res.end(); }
      else { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); }
    })().catch((error) => { errors.push(error); res.writeHead(500); res.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { baseUrl, seen, holdReceipt() {
    receiptHold = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    return { entered: receiptHold.entered.promise, release: receiptHold.release.resolve };
  }, rpcUrl: `${baseUrl}/rpc?key=synthetic-private-rpc`, events, errors, salt,
    async close() { receiptHold?.release.resolve(); server.closeIdleConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } };
}

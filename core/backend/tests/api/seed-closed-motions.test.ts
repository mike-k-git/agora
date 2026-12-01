import assert from "node:assert/strict";
import { test } from "node:test";

import type { PrismaClient } from "../../src/generated/prisma/client";
import type { DecisionChainResult } from "../../src/modules/motions/decision-chain";
import { applyClosedMotions, type ClosedMotionOptions } from "../../src/modules/seed/closed-motions";
import type { SeedScenario } from "../../src/modules/seed/scenario";

// The seed's closed motions (closed-motions.ts) against stand-ins for the
// database, Core's routes and the chain. The real flow runs in dev
// (infra/seed/rerun-check.sh); these cases reach the branches a dev run
// rarely does: each way a kept motion can be wrong, and a refused ballot.

const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const WRITER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const MOTION_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

const scenario: SeedScenario = {
  buildings: [{
    name: "Testhof 1",
    address: "Test street 1",
    admin: "admin@test",
    units: ["1A", "2A"],
    residents: [],
    motions: [{
      kind: "CLOSED",
      title: "Install bike racks",
      description: "Bike racks.",
      quorum: "0.5000",
      passing: "0.5000",
      ballots: [
        { email: "owner1@test", unit: "1A", choice: "yes" },
        { email: "owner2@test", unit: "2A", choice: "yes" },
      ],
      expected: "CLOSED_YES",
    }],
  }],
  pendingRequest: { email: "x@test", name: "x", address: "x" },
};

const matched: DecisionChainResult = {
  kind: "matched",
  evidence: {
    chainId: 31337, contractAddress: CONTRACT, writerAddress: WRITER, blockTag: "latest",
    blockNumber: "0x1", blockHash: `0x${"a".repeat(64)}`, blockTimestamp: "0x1", verifiedAt: "2026-11-30T00:00:00.000Z",
  },
};

interface World {
  // The motion as the database holds it; null = not seeded yet.
  existing: { status: string } | null;
  sealed: { chainId: number; contractAddress: string } | null;
  chain: DecisionChainResult;
  result: { status: string; tallyYes: string; tallyNo: string; ballotUnitCount: number };
  receiptStatus: number;
  // Answers of the ballot route, in order; the last one repeats.
  ballots: { status: number; body: string }[];
  // Statuses the seed's waits read, in order; the last one repeats.
  statuses: string[];
}

function world(overrides: Partial<World> = {}): World {
  return {
    existing: { status: "CLOSED_YES" },
    sealed: { chainId: 31337, contractAddress: CONTRACT.toLowerCase() },
    chain: matched,
    result: { status: "CLOSED_YES", tallyYes: "2", tallyNo: "0", ballotUnitCount: 2 },
    receiptStatus: 200,
    ballots: [{ status: 201, body: "{}" }],
    statuses: ["OPEN", "CLOSED_YES"],
    ...overrides,
  };
}

function run(w: World) {
  const calls: string[] = [];
  const logs: string[] = [];
  let clock = 0;
  let ballotAnswer = 0;
  let statusRead = 0;
  const prisma = {
    organizationAdmin: { findFirst: async () => ({ organizationId: ORG_ID, userId: "33333333-3333-4333-8333-333333333333" }) },
    motion: {
      findFirst: async () => (w.existing === null ? null : { id: MOTION_ID, status: w.existing.status }),
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        const status = w.statuses[Math.min(statusRead++, w.statuses.length - 1)];
        return where.id.in.map((id) => ({ id, status }));
      },
    },
    motionDecisionAggregate: {
      findUnique: async () => (w.sealed === null ? null : {
        rosterRoot: "b".repeat(64), decisionDigest: "c".repeat(64), writerAddress: WRITER.toLowerCase(), ...w.sealed,
      }),
    },
    unit: { findFirst: async ({ where }: { where: { number: string } }) => ({ id: `unit-${where.number}` }) },
    $executeRaw: async () => 1,
    $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations),
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = String(input).replace("http://core", "");
    calls.push(`${init?.method ?? "GET"} ${path.replace(/[0-9a-f-]{36}/g, ":id")}`);
    if (path === "/auth/login") return json(200, { accessToken: "a", refreshToken: "r" });
    if (path === "/auth/logout") return new Response(null, { status: 204 });
    if (path.endsWith("/ballots")) {
      const answer = w.ballots[Math.min(ballotAnswer++, w.ballots.length - 1)];
      return new Response(answer.body, { status: answer.status });
    }
    if (path.endsWith("/result")) return json(200, w.result);
    if (path.includes("/receipt/")) return json(w.receiptStatus, {});
    return json(404, {});
  };
  const options: ClosedMotionOptions = {
    prisma: prisma as unknown as PrismaClient,
    baseUrl: "http://core",
    rpcUrl: "http://anvil:8545",
    profileJson: JSON.stringify({ chain: { chainId: 31337, contractAddress: CONTRACT, writerAddress: WRITER } }),
    log: (line) => logs.push(line),
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    fetch: fetch as typeof globalThis.fetch,
    readDecision: async () => w.chain,
  };
  return { promise: applyClosedMotions(scenario, options), calls, logs, elapsed: () => clock };
}

const RESET = /make seed-reset/;
const ANVIL = /make stop-dev && make dev-detach/;

test("a kept closed motion is checked on the chain and by its result and receipt", async () => {
  const r = run(world());
  await r.promise;
  assert.ok(r.calls.includes("GET /motions/:id/result"), r.calls.join(", "));
  assert.ok(r.calls.some((call) => call.startsWith("GET /motions/:id/receipt/")), r.calls.join(", "));
  assert.ok(!r.calls.some((call) => call.endsWith("/ballots")), "a kept motion gets no ballot");
  assert.match(r.logs.join("\n"), /kept Testhof 1: Install bike racks: CLOSED_YES, .*result and receipt checked/);
});

test("a kept closed motion whose result differs stops the seed", async () => {
  const r = run(world({ result: { status: "CLOSED_YES", tallyYes: "1", tallyNo: "1", ballotUnitCount: 2 } }));
  await assert.rejects(r.promise, (error: Error) =>
    /Testhof 1: Install bike racks: result is CLOSED_YES 1 yes \/ 1 no over 2 units, expected CLOSED_YES 2 \/ 0/.test(error.message)
    && RESET.test(error.message));
});

test("a kept closed motion whose receipt is refused stops the seed and asks for a reset", async () => {
  const r = run(world({ receiptStatus: 404 }));
  await assert.rejects(r.promise, (error: Error) =>
    /Testhof 1: Install bike racks: receipt for .* answered 404/.test(error.message) && RESET.test(error.message));
});

test("a kept motion in another closed state stops the seed and asks for a reset", async () => {
  const r = run(world({ existing: { status: "CLOSED_NO" } }));
  await assert.rejects(r.promise, (error: Error) =>
    /Install bike racks exists as CLOSED_NO, expected CLOSED_YES/.test(error.message) && RESET.test(error.message));
});

test("a kept motion that is not closed stops the seed as a stopped run", async () => {
  const r = run(world({ existing: { status: "OPEN" } }));
  await assert.rejects(r.promise, /exists as OPEN, not closed: an earlier run stopped halfway\. Run 'make seed-reset'/);
});

test("a kept closed motion with no sealed decision stops the seed", async () => {
  const r = run(world({ sealed: null }));
  await assert.rejects(r.promise, /Install bike racks is closed but has no sealed decision\. Run 'make seed-reset'/);
});

test("a kept closed motion sealed on another contract stops the seed", async () => {
  const r = run(world({ sealed: { chainId: 31337, contractAddress: "0x0000000000000000000000000000000000000001" } }));
  await assert.rejects(r.promise, /was sealed on chain 31337 contract 0x0000000000000000000000000000000000000001, but this core-backend uses chain 31337 contract 0x5FbDB/);
});

test("a kept closed motion whose decision is gone from the chain (anvil restarted) names both ways back", async () => {
  const r = run(world({ chain: { kind: "operator", errorCode: "invalid_decision_chain_evidence" } }));
  await assert.rejects(r.promise, (error: Error) =>
    /Install bike racks: its decision is not on the chain \(invalid_decision_chain_evidence\)/.test(error.message)
    && RESET.test(error.message) && ANVIL.test(error.message));
  assert.ok(!r.calls.includes("GET /motions/:id/result"), "no result check once the chain fails");
});

test("a chain that does not answer stops the seed without a reset hint", async () => {
  const r = run(world({ chain: { kind: "unavailable", errorCode: "decision_rpc_unavailable" } }));
  await assert.rejects(r.promise, (error: Error) =>
    /the chain did not answer \(decision_rpc_unavailable\)\. Is anvil running\?/.test(error.message) && !RESET.test(error.message));
});

test("a ballot refused as motion_unavailable right after OPEN is tried again", async () => {
  const refused = { status: 409, body: '{"outcome":"refused","errorCode":"motion_unavailable"}' };
  const r = run(world({ existing: null, ballots: [refused, refused, { status: 201, body: "{}" }] }));
  await r.promise;
  assert.equal(r.calls.filter((call) => call.endsWith("/ballots")).length, 4, "3 tries for the first ballot, 1 for the second");
});

test("a ballot still refused as motion_unavailable after 2 seconds stops the seed", async () => {
  const r = run(world({ existing: null, ballots: [{ status: 409, body: '{"outcome":"refused","errorCode":"motion_unavailable"}' }] }));
  await assert.rejects(r.promise, /owner1@test voting yes for 1A answered 409 .*motion_unavailable/);
  const tries = r.calls.filter((call) => call.endsWith("/ballots")).length;
  assert.ok(tries >= 8 && tries <= 10, `tried ${tries} times`);
});

test("a ballot refused for another reason stops the seed at once", async () => {
  const r = run(world({ existing: null, ballots: [{ status: 409, body: '{"outcome":"refused","errorCode":"deadline_reached"}' }] }));
  await assert.rejects(r.promise, /answered 409 .*deadline_reached/);
  assert.equal(r.calls.filter((call) => call.endsWith("/ballots")).length, 1);
});

test("motions that never open name the anvil restart among the causes", async () => {
  const r = run(world({ existing: null, statuses: ["PUBLISHED"] }));
  await assert.rejects(r.promise, (error: Error) =>
    /gave up waiting: Testhof 1: Install bike racks is PUBLISHED, waiting for OPEN/.test(error.message)
    && RESET.test(error.message) && ANVIL.test(error.message));
});

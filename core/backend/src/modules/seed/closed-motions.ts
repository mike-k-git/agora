import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { PrismaClient } from "../../generated/prisma/client";
import {
  createDecisionChainReader,
  type DecisionChainResult,
  type TrustedDecisionChain,
} from "../motions/decision-chain";
import { SEED_PASSWORD, type SeedMotion, type SeedScenario } from "./scenario";

// Closed motions for `make seed` in dev (#198). A closed state is only real
// when the motion went through OPEN, ballots, seal and a verified result, and
// that takes a voting window of at least 30 minutes. So the seed inserts each
// motion as PUBLISHED with a window that started 28 minutes ago and ends in 2,
// then lets Core's voting routine do the rest: it opens the motion, the seeded
// owners vote through Core's ballot route, and the routine closes, seals and
// verifies it. Takes about 3 minutes on Anvil.
//
// The insert is the only write that bypasses Core's services: a motion with a
// window in the past cannot be published through them. It turns the table's
// triggers off for that one statement, which takes a superuser database role.
// Core's role is one in prod as well as in dev (Postgres creates it as
// CORE_DB_USER), so the role does not keep this out of prod: seed-scenario.ts
// calls it only when NODE_ENV is development.

type ClosedMotion = Extract<SeedMotion, { kind: "CLOSED" }>;

// Opening and voting must land before the window ends; they took about 20 s
// on a Linux laptop, so 2 minutes leaves a slow machine room. Sealing and
// verifying take a few seconds after the window ends.
const WINDOW_STARTED_MS = 28 * 60 * 1000;
const WINDOW_LEFT_MS = 2 * 60 * 1000;
const OPEN_WAIT_MS = WINDOW_LEFT_MS;
// A SEAL pass that fails keeps its attempt leased (sealLeaseSeconds, 180 s in
// docker-compose.dev.yml) and Core takes it again only after that: 188 s
// between the two attempts after a clock step on WSL2 (30/11). 4 minutes
// covers one such retry plus closing, tallying and verifying.
const RESULT_WAIT_AFTER_CLOSE_MS = 4 * 60 * 1000;
const POLL_MS = 2000;
const REQUEST_TIMEOUT_MS = 10_000;
const CHAIN_MAX_RESPONSE_BYTES = 65_536;
const RESET_HINT = "Run 'make seed-reset' to start over.";
// Restarting anvil alone also erases the contract, and only anvil-deployer,
// which runs when the stack starts, deploys it again.
const ANVIL_HINT =
  "If anvil was restarted on its own, its contract is gone too: run 'make stop-dev && make dev-detach' to deploy it again, then 'make seed-reset'.";
// Core takes a ballot only once the motion's open confirmation is not later
// than its clock. A clock stepped back refuses ballots for that long right
// after OPEN (on a WSL2 laptop: about 0.65 s back every 30 s, measured
// 30/11), so a refused ballot is tried again for about three times that.
const BALLOT_RETRY_MS = 2000;
const BALLOT_RETRY_POLL_MS = 250;

// Only the chain part of Core's voting profile (CORE_VOTING_PROFILE_JSON);
// Core's own parse in voting-application.ts checks the whole profile.
const profileChainSchema = z.object({
  chain: z.object({
    chainId: z.union([z.literal(31337), z.literal(43113)]),
    contractAddress: z.string().min(1),
    writerAddress: z.string().min(1),
  }),
});

const TERMINAL = new Set(["CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN"]);
// Waiting longer changes nothing once a motion is here; SEAL_FAILED waits for the operator.
const SETTLED = new Set([...TERMINAL, "SEAL_FAILED"]);

interface Target {
  id: string;
  label: string;
  organizationId: string;
  motion: ClosedMotion;
}

export interface ClosedMotionOptions {
  prisma: PrismaClient;
  baseUrl: string;
  // CORE_VOTING_RPC_URL and CORE_VOTING_PROFILE_JSON of this core-backend.
  rpcUrl: string;
  profileJson: string;
  log: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  // Tests replace Core's HTTP routes and the chain; the seed uses the real ones.
  fetch?: typeof fetch;
  readDecision?: (chain: TrustedDecisionChain, decision: SealedDecision) => Promise<DecisionChainResult>;
}

interface SealedDecision {
  motionId: string;
  rosterRoot: string;
  decisionDigest: string;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function applyClosedMotions(scenario: SeedScenario, options: ClosedMotionOptions): Promise<void> {
  const { prisma, log, now = Date.now } = options;
  const chain = trustedChain(options);
  const targets: Target[] = [];
  for (const building of scenario.buildings) {
    const closed = building.motions.filter((motion): motion is ClosedMotion => motion.kind === "CLOSED");
    if (closed.length === 0) continue;
    const admin = await prisma.organizationAdmin.findFirst({
      where: { user: { email: building.admin }, organization: { name: building.name } },
      select: { organizationId: true, userId: true },
    });
    if (admin?.organizationId == null || admin.userId == null) {
      throw new Error(`${building.name} has no admin ${building.admin}; the scenario did not run`);
    }
    for (const motion of closed) {
      const label = `${building.name}: ${motion.title}`;
      const existing = await prisma.motion.findFirst({
        where: { organizationId: admin.organizationId, title: motion.title },
        select: { id: true, status: true },
      });
      if (existing !== null) {
        if (existing.status === motion.expected) {
          await checkAnchored(options, chain, existing.id, label);
          await checkResult(options, { id: existing.id, label, organizationId: admin.organizationId, motion });
          log(`kept ${label}: ${motion.expected}, its decision is on the chain, result and receipt checked`);
          continue;
        }
        if (existing.status !== null && TERMINAL.has(existing.status)) {
          throw new Error(`${label} exists as ${existing.status}, expected ${motion.expected}. ${RESET_HINT}`);
        }
        throw new Error(
          `${label} exists as ${existing.status ?? "no status"}, not closed: an earlier run stopped halfway. ${RESET_HINT}`,
        );
      }
      const id = await insertPublished(prisma, admin.organizationId, admin.userId, motion);
      log(`inserted ${label} as published, window ends in ${WINDOW_LEFT_MS / 60000} min`);
      targets.push({ id, label, organizationId: admin.organizationId, motion });
    }
  }
  if (targets.length === 0) return;

  const closesAt = now() + WINDOW_LEFT_MS;
  await waitForStatus(options, targets, (status) => status === "OPEN", now() + OPEN_WAIT_MS, () => "OPEN");
  log("the motions are open; the owners vote");
  for (const target of targets) {
    for (const ballot of target.motion.ballots) {
      await castBallot(options, target, ballot);
    }
  }
  log("waiting for the window to end and the results to be sealed (about 2 min)");
  await waitForStatus(
    options,
    targets,
    (status, target) => status === target.motion.expected,
    closesAt + RESULT_WAIT_AFTER_CLOSE_MS,
    (target) => target.motion.expected,
  );
  for (const target of targets) {
    await checkResult(options, target);
    log(`closed ${target.label} as ${target.motion.expected}, result and receipt checked`);
  }
}

function trustedChain({ rpcUrl, profileJson }: ClosedMotionOptions): TrustedDecisionChain {
  let profile: z.infer<typeof profileChainSchema>;
  try {
    profile = profileChainSchema.parse(JSON.parse(profileJson));
  } catch {
    throw new Error("CORE_VOTING_PROFILE_JSON has no valid chain part; cannot check closed motions against the chain");
  }
  return { ...profile.chain, rpcUrl, fujiAcknowledgementsFinalized: false };
}

function readFromChain(chain: TrustedDecisionChain, decision: SealedDecision): Promise<DecisionChainResult> {
  return createDecisionChainReader({
    trusted: chain,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: CHAIN_MAX_RESPONSE_BYTES,
  }).read(decision);
}

// A closed motion counts as seeded only while the chain still holds its
// decision. Anvil keeps no state across a restart, so after one the database
// says closed while the contract holds nothing: only a reset fixes that.
async function checkAnchored(
  { prisma, readDecision = readFromChain }: ClosedMotionOptions,
  chain: TrustedDecisionChain,
  motionId: string,
  label: string,
): Promise<void> {
  const sealed = await prisma.motionDecisionAggregate.findUnique({
    where: { motionId },
    select: { rosterRoot: true, decisionDigest: true, chainId: true, contractAddress: true, writerAddress: true },
  });
  if (sealed === null) throw new Error(`${label} is closed but has no sealed decision. ${RESET_HINT}`);
  // The aggregate stores addresses lowercase; the profile may be checksummed.
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (sealed.chainId !== chain.chainId || !same(sealed.contractAddress, chain.contractAddress)
    || !same(sealed.writerAddress, chain.writerAddress)) {
    throw new Error(
      `${label} was sealed on chain ${sealed.chainId} contract ${sealed.contractAddress}, but this core-backend uses chain ${chain.chainId} contract ${chain.contractAddress}. ${RESET_HINT}`,
    );
  }
  const read = await readDecision(chain, {
    motionId,
    rosterRoot: sealed.rosterRoot,
    decisionDigest: sealed.decisionDigest,
  });
  if (read.kind === "matched") return;
  if (read.kind === "unavailable") {
    throw new Error(`${label}: the chain did not answer (${read.errorCode}). Is anvil running?`);
  }
  throw new Error(
    `${label}: its decision is not on the chain (${read.errorCode}); was anvil restarted since the seed? ${RESET_HINT} ${ANVIL_HINT}`,
  );
}

// Also used by the e2e fixtures (tests/e2e/fixtures/fixture.ts), which pass a
// shorter windowLeftMs: the window still lasts 30 minutes in all, so Core
// accepts it, but it started earlier.
export async function insertPublished(
  prisma: PrismaClient,
  organizationId: string,
  adminId: string,
  motion: Pick<ClosedMotion, "title" | "description" | "quorum" | "passing">,
  windowLeftMs: number = WINDOW_LEFT_MS,
): Promise<string> {
  const id = randomUUID();
  const now = Date.now();
  const opensAt = new Date(now - (WINDOW_STARTED_MS + WINDOW_LEFT_MS - windowLeftMs));
  const closesAt = new Date(now + windowLeftMs);
  await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    prisma.$executeRaw`
      INSERT INTO motions (id, organization_id, title, description, status, vote_type,
        quorum_threshold, passing_threshold, opens_at, closes_at, created_by_user_id, created_at, updated_at)
      VALUES (${id}::uuid, ${organizationId}::uuid, ${motion.title}, ${motion.description}, 'PUBLISHED', 'OWNER_VOTING',
        ${motion.quorum}::numeric, ${motion.passing}::numeric, ${opensAt}, ${closesAt}, ${adminId}::uuid, now(), now())`,
  ]);
  return id;
}

async function waitForStatus(
  { prisma, sleep = wait, now = Date.now }: ClosedMotionOptions,
  targets: Target[],
  reached: (status: string, target: Target) => boolean,
  deadline: number,
  want: (target: Target) => string,
): Promise<void> {
  let pending = targets;
  let statuses = new Map<string, string>();
  for (;;) {
    const rows = await prisma.motion.findMany({
      where: { id: { in: pending.map((target) => target.id) } },
      select: { id: true, status: true },
    });
    statuses = new Map(rows.map((row) => [row.id, row.status ?? "no status"]));
    pending = pending.filter((target) => !reached(statuses.get(target.id) ?? "missing", target));
    if (pending.length === 0) return;
    const settled = pending.filter((target) => SETTLED.has(statuses.get(target.id) ?? "missing"));
    if (settled.length > 0) {
      const lines = settled.map((target) => `${target.label} ended as ${statuses.get(target.id)}, expected ${want(target)}`);
      throw new Error(`${lines.join("; ")}. ${RESET_HINT}`);
    }
    if (now() > deadline) {
      const lines = pending.map(
        (target) => `${target.label} is ${statuses.get(target.id) ?? "missing"}, waiting for ${want(target)}`,
      );
      throw new Error(
        `gave up waiting: ${lines.join("; ")}. Is Core's voting routine running (CORE_VOTING_ENABLED, anvil, vms)? ${RESET_HINT} ${ANVIL_HINT}`,
      );
    }
    await sleep(POLL_MS);
  }
}

async function request(
  { baseUrl, fetch: send = fetch }: ClosedMotionOptions,
  method: "GET" | "POST",
  path: string,
  { token, body }: { token?: string; body?: unknown } = {},
): Promise<Response> {
  return send(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function signedIn<T>(options: ClosedMotionOptions, email: string, act: (token: string) => Promise<T>): Promise<T> {
  const login = await request(options, "POST", "/auth/login", { body: { email, password: SEED_PASSWORD } });
  if (login.status !== 200) throw new Error(`${email}: sign-in answered ${login.status}, expected 200`);
  const tokens = (await login.json()) as { accessToken: string; refreshToken: string };
  try {
    return await act(tokens.accessToken);
  } finally {
    await request(options, "POST", "/auth/logout", { body: { refreshToken: tokens.refreshToken } });
  }
}

async function unitId(prisma: PrismaClient, organizationId: string, number: string): Promise<string> {
  const unit = await prisma.unit.findFirst({ where: { organizationId, number }, select: { id: true } });
  if (unit === null) throw new Error(`no unit ${number} in the building`);
  return unit.id;
}

async function castBallot(
  options: ClosedMotionOptions,
  target: Target,
  ballot: ClosedMotion["ballots"][number],
): Promise<void> {
  const { prisma, sleep = wait, now = Date.now } = options;
  const unit = await unitId(prisma, target.organizationId, ballot.unit);
  await signedIn(options, ballot.email, async (token) => {
    const until = now() + BALLOT_RETRY_MS;
    for (;;) {
      const response = await request(options, "POST", `/motions/${target.id}/ballots`, {
        token,
        body: { unitId: unit, choice: ballot.choice },
      });
      if (response.status === 200 || response.status === 201) return;
      const text = await response.text();
      if (response.status === 409 && text.includes('"motion_unavailable"') && now() < until) {
        await sleep(BALLOT_RETRY_POLL_MS);
        continue;
      }
      throw new Error(
        `${target.label}: ${ballot.email} voting ${ballot.choice} for ${ballot.unit} answered ${response.status} ${text}`,
      );
    }
  });
}

// The result as residents read it, and one receipt that Core verified against
// the chain before handing it out.
async function checkResult(options: ClosedMotionOptions, target: Target): Promise<void> {
  const { prisma } = options;
  const voter = target.motion.ballots[0];
  if (voter === undefined) throw new Error(`${target.label} has no ballot to check a receipt with`);
  const unit = await unitId(prisma, target.organizationId, voter.unit);
  const yes = target.motion.ballots.filter((ballot) => ballot.choice === "yes").length;
  const no = target.motion.ballots.length - yes;
  await signedIn(options, voter.email, async (token) => {
    const result = await request(options, "GET", `/motions/${target.id}/result`, { token });
    if (result.status !== 200) throw new Error(`${target.label}: result answered ${result.status} ${await result.text()}. ${RESET_HINT}`);
    const body = (await result.json()) as { status: string; tallyYes: string; tallyNo: string; ballotUnitCount: number };
    if (body.status !== target.motion.expected || Number(body.tallyYes) !== yes || Number(body.tallyNo) !== no
      || body.ballotUnitCount !== target.motion.ballots.length) {
      throw new Error(
        `${target.label}: result is ${body.status} ${body.tallyYes} yes / ${body.tallyNo} no over ${body.ballotUnitCount} units, expected ${target.motion.expected} ${yes} / ${no} over ${target.motion.ballots.length}. ${RESET_HINT}`,
      );
    }
    const receipt = await request(options, "GET", `/motions/${target.id}/receipt/${unit}`, { token });
    if (receipt.status !== 200) throw new Error(`${target.label}: receipt for ${voter.unit} answered ${receipt.status}. ${RESET_HINT}`);
  });
}

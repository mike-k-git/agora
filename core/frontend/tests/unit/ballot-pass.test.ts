import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import { BALLOT_PASS_SECONDS, hasBallotPass, issueBallotPass } from "@/lib/api/ballot-pass";
import { handleCast, handlePass, handleWithdraw } from "@/lib/api/ballots";
import type { AuthIdentity } from "@/lib/api/types";
import { issueSession, SESSION_COOKIE } from "@/lib/auth/session";

const jar = new Map<string, string>();
const options = new Map<string, { path?: string; httpOnly?: boolean; sameSite?: string; maxAge?: number }>();
(globalThis as { testCookies?: Map<string, string> }).testCookies = jar;
(globalThis as { testCookieOptions?: typeof options }).testCookieOptions = options;

const USER = "11111111-1111-4111-8111-111111111111";
const MOTION = "22222222-2222-4222-8222-222222222222";
const OTHER_MOTION = "33333333-3333-4333-8333-333333333333";
const UNIT = "44444444-4444-4444-8444-444444444444";

const identity: AuthIdentity = {
  userId: USER,
  name: null,
  email: "owner@example.test",
  panel: "resident",
  activeOrgId: null,
  activeUnitId: null,
  memberships: [],
};

const same = { origin: "http://localhost:3000", host: "localhost:3000" };
const post = (path: string, body: unknown, headers: Record<string, string> = same) =>
  new Request(`http://localhost:3000${path}`, { method: "POST", headers, body: JSON.stringify(body) });

const realFetch = globalThis.fetch;
let sent: string[] = [];

async function signIn() {
  await issueSession(identity, {
    accessToken: "access",
    expiresAt: Date.now() + 600_000,
    refreshToken: "refresh-ballot-pass",
    refreshExpiresAt: Date.now() + 86_400_000,
  });
}

/** Issues a pass as if it had been issued `msAgo` before now. */
async function issuedAgo(msAgo: number, userId = USER, motionId = MOTION) {
  const realNow = Date.now;
  Date.now = () => realNow() - msAgo;
  try {
    await issueBallotPass(userId, motionId);
  } finally {
    Date.now = realNow;
  }
}

beforeEach(() => {
  jar.clear();
  options.clear();
  sent = [];
  process.env.AGORA_API_URL = "http://core.test";
  delete process.env.USE_MOCK_DATA;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push(`${init.method ?? "GET"} ${new URL(String(url)).pathname}`);
    return Response.json(
      { motion_id: MOTION, unit_id: UNIT, choice: "yes", salt: "f".repeat(64), leaf_hash: "a".repeat(64) },
      { status: 201 },
    );
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.AGORA_API_URL;
});

describe("a ballot pass", () => {
  test("is for one person and one motion, for ten minutes", async () => {
    assert.equal(await issueBallotPass(USER, MOTION), BALLOT_PASS_SECONDS);
    assert.equal(await hasBallotPass(USER, MOTION), true);
    assert.equal(await hasBallotPass(USER, OTHER_MOTION), false);
    assert.equal(await hasBallotPass("someone-else", MOTION), false);
  });

  test("is seen only by that motion's ballot routes, and never by scripts", async () => {
    await issueBallotPass(USER, MOTION);
    const set = options.get("ballot-pass");

    assert.equal(set?.path, `/api/motions/${MOTION}/ballots`);
    assert.equal(set?.httpOnly, true);
    assert.equal(set?.sameSite, "strict");
    assert.equal(set?.maxAge, BALLOT_PASS_SECONDS);
  });

  test("ends after ten minutes", async () => {
    await issuedAgo(BALLOT_PASS_SECONDS * 1000 - 5_000);
    assert.equal(await hasBallotPass(USER, MOTION), true);

    await issuedAgo(BALLOT_PASS_SECONDS * 1000 + 5_000);
    assert.equal(await hasBallotPass(USER, MOTION), false);
  });

  test("is not a session token, and a session token is not a pass", async () => {
    await signIn();
    jar.set("ballot-pass", jar.get(SESSION_COOKIE)!);
    assert.equal(await hasBallotPass(USER, MOTION), false);
  });
});

describe("the ballot routes with a pass", () => {
  test("a vote without a pass reaches nobody, and says why", async () => {
    await signIn();
    const response = await handleCast(post(`/api/motions/${MOTION}/ballots`, { unitId: UNIT, choice: "yes" }), MOTION);

    assert.equal(response.status, 428);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(sent, []);
  });

  test("a withdrawal without a pass reaches nobody", async () => {
    await signIn();
    const response = await handleWithdraw(post(`/api/motions/${MOTION}/ballots/withdrawal`, { unitId: UNIT }), MOTION);

    assert.equal(response.status, 428);
    assert.deepEqual(sent, []);
  });

  test("a pass for another motion does not open this one", async () => {
    await signIn();
    await issueBallotPass(USER, OTHER_MOTION);
    const response = await handleCast(post(`/api/motions/${MOTION}/ballots`, { unitId: UNIT, choice: "yes" }), MOTION);

    assert.equal(response.status, 428);
    assert.deepEqual(sent, []);
  });

  test("with a live pass the vote goes to Core once", async () => {
    await signIn();
    await issueBallotPass(USER, MOTION);
    const response = await handleCast(post(`/api/motions/${MOTION}/ballots`, { unitId: UNIT, choice: "yes" }), MOTION);

    assert.equal(response.status, 200);
    assert.deepEqual(sent, [`POST /motions/${MOTION}/ballots`]);
  });
});

describe("opening a pass", () => {
  test("needs a session, sends nothing to Core, and answers when it ends", async () => {
    await signIn();
    const response = await handlePass(post(`/api/motions/${MOTION}/ballots/pass`, {}), MOTION);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { expiresIn: BALLOT_PASS_SECONDS });
    assert.equal(await hasBallotPass(USER, MOTION), true);
    assert.deepEqual(sent, []);
  });

  test("is refused from another site, without a session, or for a malformed id", async () => {
    assert.equal(
      (await handlePass(post("/x", {}, { origin: "https://evil.example", host: "localhost:3000" }), MOTION)).status,
      403,
    );
    assert.equal((await handlePass(post("/x", {}), MOTION)).status, 401);
    await signIn();
    assert.equal((await handlePass(post("/x", {}), "../etc")).status, 400);
    assert.equal(jar.has("ballot-pass"), false);
  });
});

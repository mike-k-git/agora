import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { castBallot, handleCast, handleWithdraw, withdrawBallot } from "@/lib/api/ballots";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { en as t } from "@/lib/i18n/en";

const MOTION = "11111111-1111-4111-8111-111111111111";
const UNIT = "22222222-2222-4222-8222-222222222222";
const SALT = "f".repeat(64);
const LEAF = "a".repeat(64);
const receipt = { motion_id: MOTION, unit_id: UNIT, choice: "yes", salt: SALT, leaf_hash: LEAF };
const body = { unitId: UNIT, choice: "yes" as const };

const viewer: ScopedViewer = {
  userId: "user-1",
  name: null,
  email: "owner@example.test",
  panel: "resident",
  role: "resident",
  memberships: [],
};

type Seen = { url: string; method: string; body: unknown; headers: Headers };

/** Runs one route call against a fake Core, keeping what it was sent and what got logged. */
async function withCore(answer: () => Response | Promise<Response>, run: () => Promise<Response>) {
  const previous = {
    url: process.env.AGORA_API_URL,
    mock: process.env.USE_MOCK_DATA,
    fetch: globalThis.fetch,
    log: console.error,
  };
  const seen: Seen[] = [];
  const logged: string[] = [];
  process.env.AGORA_API_URL = "http://core.test";
  delete process.env.USE_MOCK_DATA;
  console.error = (...parts: unknown[]) => logged.push(parts.join(" "));
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({
      url: String(url),
      method: init.method ?? "GET",
      body: init.body,
      headers: new Headers(init.headers),
    });
    return answer();
  }) as typeof fetch;

  try {
    const response = await run();
    return { response, seen, logged };
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
    if (previous.mock !== undefined) process.env.USE_MOCK_DATA = previous.mock;
  }
}

const refusal = (status: number, outcome: string, errorCode: string) => () =>
  Response.json({ outcome, errorCode }, { status });

function assertPrivate(response: Response) {
  assert.equal(response.headers.get("cache-control"), "private, no-store");
}

describe("casting a ballot", () => {
  test("sends Core exactly the agreed request, once", async () => {
    const { seen } = await withCore(
      () => Response.json(receipt, { status: 201 }),
      () => castBallot(viewer, MOTION, body),
    );
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `http://core.test/motions/${MOTION}/ballots`);
    assert.equal(seen[0].method, "POST");
    assert.deepEqual(JSON.parse(String(seen[0].body)), { unitId: UNIT, choice: "yes" });
    assert.equal(seen[0].headers.get("content-type"), "application/json");
  });

  for (const status of [200, 201]) {
    test(`answers a ${status} with the confirmation, and the salt stops here`, async () => {
      const { response, logged } = await withCore(
        () => Response.json(receipt, { status }),
        () => castBallot(viewer, MOTION, body),
      );
      assert.equal(response.status, 200);
      assertPrivate(response);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), { motionId: MOTION, unitId: UNIT, choice: "yes", leafHash: LEAF });
      assert.doesNotMatch(text, new RegExp(`salt|${SALT}`));
      assert.deepEqual(logged, []);
    });
  }

  test("escapes an id into the path", async () => {
    const { seen } = await withCore(
      () => Response.json({}, { status: 500 }),
      () => castBallot(viewer, "a/b", body),
    );
    assert.equal(seen[0].url, "http://core.test/motions/a%2Fb/ballots");
  });
});

describe("withdrawing a ballot", () => {
  test("sends a DELETE with no body and no JSON content type", async () => {
    const { seen, response } = await withCore(
      () => new Response(null, { status: 204 }),
      () => withdrawBallot(viewer, MOTION, UNIT),
    );
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `http://core.test/motions/${MOTION}/ballots/${UNIT}`);
    assert.equal(seen[0].method, "DELETE");
    assert.equal(seen[0].body, undefined);
    assert.equal(seen[0].headers.get("content-type"), null);
    assert.equal(response.status, 204);
    assertPrivate(response);
  });

  test("a success other than the documented 204 is unknown", async () => {
    const { response } = await withCore(
      () => Response.json({}, { status: 200 }),
      () => withdrawBallot(viewer, MOTION, UNIT),
    );
    assert.equal(response.status, 502);
  });
});

describe("Core's answers, as the browser gets them", () => {
  const cases: [string, () => Response, number, string][] = [
    ["no access", refusal(403, "refused", "access_refused"), 403, t.ballots.failure.noAccess],
    ["motion unavailable", refusal(409, "refused", "motion_unavailable"), 409, t.ballots.failure.notOpen],
    ["deadline", refusal(409, "refused", "deadline_reached"), 409, t.ballots.failure.notOpen],
    ["not open", refusal(409, "rejected", "motion_not_open"), 409, t.ballots.failure.notOpen],
    ["lock", refusal(503, "retry", "lock_unavailable"), 423, t.ballots.failure.locked],
    ["operator", refusal(503, "operator", "ballot_unavailable"), 503, t.ballots.failure.unavailable],
    ["ambiguous", refusal(502, "unknown", "ballot_outcome_unknown"), 502, t.ballots.failure.unknown],
    ["bad input", () => Response.json({ detail: "x" }, { status: 400 }), 400, t.ballots.failure.invalid],
    ["dead session", () => Response.json({ detail: "x" }, { status: 401 }), 401, t.ballots.failure.signIn],
    ["server error", () => Response.json({ detail: "users_pkey" }, { status: 500 }), 502, t.ballots.failure.unknown],
    ["unreadable success", () => new Response("<html>", { status: 200 }), 502, t.ballots.failure.unknown],
    ["wrong receipt", () => Response.json({ ...receipt, choice: "no" }), 502, t.ballots.failure.unknown],
    ["unlisted success", () => Response.json(receipt, { status: 202 }), 502, t.ballots.failure.unknown],
    ["unregistered route", () => Response.json({ detail: "The requested route does not exist." }, { status: 404 }), 501, t.ballots.failure.notBuilt],
    ["bare 404", () => new Response("", { status: 404 }), 501, t.ballots.failure.notBuilt],
  ];

  for (const [name, answer, status, detail] of cases) {
    test(`${name}: ${status}, in the app's own words, sent once`, async () => {
      const { response, seen } = await withCore(answer, () => castBallot(viewer, MOTION, body));
      assert.equal(response.status, status);
      assertPrivate(response);
      assert.deepEqual(await response.json(), { detail });
      assert.equal(seen.length, 1);
    });
  }

  test("a lost connection is unknown, and is not sent again", async () => {
    let calls = 0;
    const { response, logged } = await withCore(
      () => {
        calls += 1;
        throw new TypeError(`fetch failed for ${MOTION}`);
      },
      () => castBallot(viewer, MOTION, body),
    );
    assert.equal(calls, 1);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { detail: t.ballots.failure.unknown });
    assert.doesNotMatch(logged.join(" "), new RegExp(MOTION));
  });

  test("with no address for Core nothing goes out, and it says unavailable", async () => {
    const previous = process.env.AGORA_API_URL;
    const mock = process.env.USE_MOCK_DATA;
    const log = console.error;
    delete process.env.AGORA_API_URL;
    delete process.env.USE_MOCK_DATA;
    console.error = () => {};
    try {
      assert.equal((await castBallot(viewer, MOTION, body)).status, 503);
    } finally {
      console.error = log;
      if (previous !== undefined) process.env.AGORA_API_URL = previous;
      if (mock !== undefined) process.env.USE_MOCK_DATA = mock;
    }
  });
});

describe("the log", () => {
  test("names the route's pattern and nothing the ballot holds", async () => {
    for (const answer of [
      refusal(502, "unknown", "ballot_outcome_unknown"),
      refusal(503, "operator", "ballot_unavailable"),
      () => Response.json({ ...receipt, choice: "no" }),
    ]) {
      const { logged } = await withCore(answer, () => castBallot(viewer, MOTION, body));
      assert.equal(logged.length, 1);
      assert.match(logged[0], /POST \/motions\/:motionId\/ballots/);
      assert.doesNotMatch(logged[0], new RegExp(`${MOTION}|${UNIT}|${SALT}|${LEAF}|yes`));
    }
  });

  test("stays quiet for a refusal that is the voter's own", async () => {
    const { logged } = await withCore(refusal(403, "refused", "access_refused"), () =>
      castBallot(viewer, MOTION, body),
    );
    assert.deepEqual(logged, []);
  });
});

describe("the routes' own guard", () => {
  const request = (headers: Record<string, string>, init: RequestInit = {}) =>
    new Request("http://localhost:3000/api/motions/m/ballots", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...init,
    });

  test("a write from another site reaches nobody", async () => {
    const { response, seen } = await withCore(
      () => Response.json(receipt, { status: 201 }),
      () => handleCast(request({ origin: "https://evil.example", host: "localhost:3000" }), MOTION),
    );
    assert.equal(response.status, 403);
    assertPrivate(response);
    assert.equal(seen.length, 0);
  });

  test("a withdrawal from another site reaches nobody", async () => {
    const { response, seen } = await withCore(
      () => new Response(null, { status: 204 }),
      () =>
        handleWithdraw(
          new Request("http://localhost:3000/x", {
            method: "POST",
            headers: { host: "localhost:3000" },
            body: JSON.stringify({ unitId: UNIT }),
          }),
          MOTION,
        ),
    );
    assert.equal(response.status, 403);
    assert.equal(seen.length, 0);
  });

  test("no session is a 401 with nothing sent", async () => {
    const same = { origin: "http://localhost:3000", host: "localhost:3000" };
    const { response, seen } = await withCore(
      () => Response.json(receipt, { status: 201 }),
      () => handleCast(request(same), MOTION),
    );
    assert.equal(response.status, 401);
    assert.equal(seen.length, 0);
  });
});

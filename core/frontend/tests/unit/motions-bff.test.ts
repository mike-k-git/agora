import { test, describe } from "node:test";
import assert from "node:assert/strict";

import type { ScopedViewer } from "@/lib/auth/viewer";
import { noStore } from "@/lib/api/handler";
import {
  createMotionDraft,
  listMotionPage,
  motionListQuerySchema,
  publishMotion,
  readMotion,
  saveMotionDraft,
} from "@/lib/api/motions";
import { ApiError } from "@/lib/mock/store";
import type { CoreMotion } from "@/lib/schemas/motion-draft";

const motion: CoreMotion = {
  id: "motion-1",
  organizationId: "org-a",
  title: "Bike rack",
  description: "Install a rack.",
  status: "DRAFT",
  voteType: "OWNER_VOTING",
  quorumThreshold: "0.5000",
  passingThreshold: "0.5000",
  opensAt: "2026-12-01T10:00:00.000Z",
  closesAt: "2026-12-01T10:30:00.000Z",
  createdAt: "2026-11-03T08:00:00.000Z",
  updatedAt: "2026-11-03T08:00:00.000Z",
  publishedAt: null,
};

const createBody = {
  organizationId: "org-a",
  title: "Bike rack",
  description: "Install a rack.",
  voteType: "OWNER_VOTING",
  quorumThreshold: "0.5000",
  passingThreshold: "0.5000",
  opensAt: "2026-12-01T10:00:00.000Z",
  closesAt: "2026-12-01T10:30:00.000Z",
};

const admin: ScopedViewer = {
  userId: "user-1",
  name: null,
  email: "admin@example.test",
  panel: "admin",
  role: "admin",
  memberships: [
    { orgId: "org-a", orgName: "Building A", orgAddress: null, isAdmin: true, units: [] },
  ],
};

type Seen = { method: string; path: string; body: string | undefined };

/** Runs one call against a fake Core, and returns everything Core was sent. */
async function withCore<T>(
  answer: () => Response,
  run: () => Promise<T>,
): Promise<{ seen: Seen[]; result: T | undefined; error: unknown }> {
  const previous = {
    url: process.env.AGORA_API_URL,
    mock: process.env.USE_MOCK_DATA,
    fetch: globalThis.fetch,
    log: console.error,
  };
  process.env.AGORA_API_URL = "http://core.test";
  delete process.env.USE_MOCK_DATA;
  console.error = () => {};

  const seen: Seen[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    seen.push({
      method: init?.method ?? "GET",
      path: url.pathname + url.search,
      body: init?.body as string | undefined,
    });
    return answer();
  };

  try {
    return { seen, result: await run(), error: undefined };
  } catch (error) {
    return { seen, result: undefined, error };
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
    if (previous.mock !== undefined) process.env.USE_MOCK_DATA = previous.mock;
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const unreachable = (): Response => {
  throw new TypeError("fetch failed");
};

describe("what the BFF sends to Core", () => {
  test("create posts the strict draft body, and only that", async () => {
    const { seen, result } = await withCore(
      () => json(201, motion),
      () => createMotionDraft(admin, createBody),
    );
    assert.deepEqual(seen.map(({ method, path }) => [method, path]), [["POST", "/motions"]]);
    assert.deepEqual(JSON.parse(seen[0].body as string), createBody);
    assert.equal(result?.orgName, "Building A");
    assert.equal(result?.quorumPercent, "50");
  });

  test("the old publish flag and amendment never reach Core", async () => {
    for (const extra of [{ publish: true }, { amendment: null }, { orgId: "org-a" }]) {
      const { seen, error } = await withCore(
        () => json(201, motion),
        () => createMotionDraft(admin, { ...createBody, ...extra }),
      );
      assert.equal(seen.length, 0);
      assert.ok(error instanceof ApiError && error.status === 400);
    }
  });

  test("a building the session does not hold is refused before Core is asked", async () => {
    const { seen, error } = await withCore(
      () => json(201, motion),
      () => createMotionDraft(admin, { ...createBody, organizationId: "org-b" }),
    );
    assert.equal(seen.length, 0);
    assert.ok(error instanceof ApiError && error.status === 404);
  });

  test("a resident panel cannot create, whatever the body says", async () => {
    const { seen, error } = await withCore(
      () => json(201, motion),
      () =>
        createMotionDraft(
          { ...admin, panel: "resident", role: "resident" },
          createBody,
        ),
    );
    assert.equal(seen.length, 0);
    assert.ok(error instanceof ApiError && error.status === 403);
  });

  test("save patches a nonempty subset, never the organization", async () => {
    const { seen } = await withCore(
      () => json(200, motion),
      () => saveMotionDraft(admin, "motion/1", { title: "New" }),
    );
    assert.deepEqual(seen, [
      { method: "PATCH", path: "/motions/motion%2F1", body: '{"title":"New"}' },
    ]);

    for (const body of [{}, { organizationId: "org-b" }, null]) {
      const refused = await withCore(
        () => json(200, motion),
        () => saveMotionDraft(admin, "motion-1", body),
      );
      assert.equal(refused.seen.length, 0);
      assert.ok(refused.error instanceof ApiError && refused.error.status === 400);
    }
  });

  test("publish posts exactly {}", async () => {
    const { seen } = await withCore(
      () => json(200, { ...motion, status: "PUBLISHED" }),
      () => publishMotion(admin, "motion-1"),
    );
    assert.deepEqual(seen, [{ method: "POST", path: "/motions/motion-1/publish", body: "{}" }]);
  });

  test("the list names one building, and passes the cursor on unread", async () => {
    const { seen, result } = await withCore(
      () => json(200, { items: [motion], nextCursor: "next==" }),
      () =>
        listMotionPage(admin, { organizationId: "org-a", scope: "drafts", cursor: "a/b=" }),
    );
    assert.equal(seen[0].path, "/motions?organizationId=org-a&scope=drafts&cursor=a%2Fb%3D");
    assert.equal(result?.nextCursor, "next==");
    assert.equal(result?.items[0].orgName, "Building A");
  });

  test("the list refuses a foreign building and a malformed query", async () => {
    const { seen, error } = await withCore(
      () => json(200, { items: [], nextCursor: null }),
      () => listMotionPage(admin, { organizationId: "org-b", scope: "active" }),
    );
    assert.equal(seen.length, 0);
    assert.ok(error instanceof ApiError && error.status === 404);

    for (const query of [
      { organizationId: "org-a", scope: "everything" },
      { scope: "active" },
      { organizationId: "org-a", scope: "active", limit: "1000" },
      { organizationId: "org-a", scope: "active", cursor: "x".repeat(1025) },
    ]) {
      assert.equal(motionListQuerySchema.safeParse(query).success, false);
    }
  });

  test("a read goes to the motion's own path", async () => {
    const { seen, result } = await withCore(
      () => json(200, motion),
      () => readMotion(admin, "motion-1"),
    );
    assert.equal(seen[0].path, "/motions/motion-1");
    assert.equal(result?.isEditableDraft, true);
  });
});

describe("what a failed write tells the screen", () => {
  const save = () => saveMotionDraft(admin, "motion-1", { title: "New" });

  const cases: [string, () => Response, number, RegExp][] = [
    ["400", () => json(400, { detail: "Invalid window." }), 400, /Invalid window/],
    ["401", () => json(401, { detail: "Not authenticated." }), 401, /Sign in again/],
    ["404", () => json(404, { detail: "Not found." }), 404, /Not found/],
    ["409", () => json(409, { detail: "Not a draft." }), 409, /Not a draft/],
    ["Core's 503, a safe refusal", () => json(503, { detail: "Busy." }), 503, /Busy/],
    ["a 500", () => json(500, { detail: "Internal." }), 504, /could not confirm/],
    ["a 502 from a proxy", () => new Response("<html>", { status: 502 }), 504, /could not confirm/],
    ["no answer at all", unreachable, 504, /could not confirm/],
    ["a success that cannot be read", () => json(200, { id: "x" }), 504, /could not confirm/],
  ];

  for (const [name, answer, status, message] of cases) {
    test(`${name} -> ${status}, with no second request`, async () => {
      const { seen, error } = await withCore(answer, save);
      assert.equal(seen.length, 1, "a write is never sent twice");
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, status);
      assert.match(error.message, message);
    });
  }

  test("a route Core does not serve yet stays 'not available yet'", async () => {
    const { error } = await withCore(
      () => json(404, { detail: "The requested route does not exist." }),
      save,
    );
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 501);
    assert.match(error.message, /not available yet/);
  });

  test("Core's words never carry internals past the unknown outcome", async () => {
    const { error } = await withCore(
      () => json(500, { detail: "duplicate key in motions_pkey" }),
      save,
    );
    assert.ok(error instanceof ApiError);
    assert.doesNotMatch(error.message, /motions_pkey/);
  });

  test("create and publish report an unknown outcome too", async () => {
    for (const run of [
      () => createMotionDraft(admin, createBody),
      () => publishMotion(admin, "motion-1"),
    ]) {
      const { seen, error } = await withCore(unreachable, run);
      assert.equal(seen.length, 1);
      assert.ok(error instanceof ApiError && error.status === 504);
    }
  });

  test("a failed read stays a plain failure: reading again is safe", async () => {
    const { error } = await withCore(unreachable, () => readMotion(admin, "motion-1"));
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 503);
    assert.match(error.message, /cannot reach/);
  });
});

test("noStore marks an answer as never to be stored", () => {
  const response = noStore(new Response("{}"));
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

describe("the list cursor stays out of the logs", () => {
  // The shape of Core's encodeMotionCursor: base64url JSON that holds the actor.
  const actor = "22222222-2222-4222-8222-222222222222";
  const cursor = Buffer.from(
    JSON.stringify({ v: 1, actor, organization: "org-a", scope: "drafts", after: "x" }),
  ).toString("base64url");

  const cases: [string, () => Response][] = [
    ["a refusal", () => json(503, { detail: "Busy." })],
    ["no answer", unreachable],
    ["a route Core does not serve", () => json(404, { detail: "The requested route does not exist." })],
    ["a dead token", () => json(401, { detail: "Not authenticated." })],
  ];

  for (const [name, answer] of cases) {
    test(`${name}: neither the log nor the message holds it`, async () => {
      const logged: string[] = [];
      const previousLog = console.error;
      const { seen, error } = await withCore(answer, async () => {
        console.error = (...args: unknown[]) => logged.push(args.join(" "));
        try {
          return await listMotionPage(admin, { organizationId: "org-a", scope: "drafts", cursor });
        } finally {
          console.error = previousLog;
        }
      });

      assert.ok(seen[0].path.includes(encodeURIComponent(cursor)), "Core still receives it");
      assert.ok(logged.length > 0, "the failure was logged");
      for (const text of [...logged, error instanceof Error ? error.message : ""]) {
        assert.equal(text.includes(cursor), false, text);
        assert.equal(text.includes(actor), false, text);
      }
    });
  }
});

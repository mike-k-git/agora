import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { readSettings, saveProfile } from "@/lib/api/profile";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { en as t } from "@/lib/i18n/en";
import { ApiError } from "@/lib/mock/store";
import {
  profileFormSchema,
  profilePatchSchema,
  toProfilePatch,
} from "@/lib/schemas/settings";

const viewer: ScopedViewer = {
  userId: "user-1",
  name: "Session Name",
  email: "owner@example.test",
  panel: "resident",
  role: "resident",
  memberships: [],
};

const profile = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "owner@example.test",
  firstName: "Ada",
  lastName: null,
  name: "Ada",
  organizations: [],
};

type Seen = { method: string; path: string; body: string | undefined };

async function withCore<T>(answer: () => Response, run: () => Promise<T>) {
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
    seen.push({
      method: init?.method ?? "GET",
      path: new URL(String(input)).pathname,
      body: init?.body as string | undefined,
    });
    return answer();
  };
  try {
    return { seen, result: await run(), error: undefined as unknown };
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

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("the name sent to Core", () => {
  test("takes either part or both, trimmed, and nothing else", () => {
    assert.deepEqual(profilePatchSchema.parse({ firstName: " Ada " }), { firstName: "Ada" });
    assert.deepEqual(profilePatchSchema.parse({ firstName: "A", lastName: "B" }), {
      firstName: "A",
      lastName: "B",
    });
    for (const body of [
      {},
      { firstName: "" },
      { firstName: "   " },
      { firstName: null },
      { firstName: "A\0B" },
      { firstName: "\ud800" },
      { firstName: "A", name: "B" },
      { firstName: "a".repeat(256) },
    ]) {
      assert.equal(profilePatchSchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });

  test("counts code points as Core does, so 255 emoji fit", () => {
    assert.ok(profilePatchSchema.safeParse({ lastName: "😀".repeat(255) }).success);
    assert.equal(profilePatchSchema.safeParse({ lastName: "😀".repeat(256) }).success, false);
  });
});

describe("the form", () => {
  const saved = { firstName: "Ada", lastName: null };

  test("lets a part that was never set stay empty", () => {
    assert.ok(profileFormSchema(saved, t).safeParse({ firstName: "Ada", lastName: "  " }).success);
  });

  test("refuses to empty a saved part, because Core cannot clear one", () => {
    const result = profileFormSchema(saved, t).safeParse({ firstName: " ", lastName: "" });
    assert.equal(result.success, false);
    assert.equal(result.error?.issues[0].message, t.settings.nameCannotBeEmptied);
  });

  test("refuses a part that is too long", () => {
    const result = profileFormSchema(saved, t).safeParse({ firstName: "a".repeat(256), lastName: "" });
    assert.equal(result.error?.issues[0].message, t.settings.nameInvalid);
  });

  test("sends only what changed, and nothing when nothing did", () => {
    assert.deepEqual(toProfilePatch({ firstName: "Grace", lastName: "" }, saved), {
      firstName: "Grace",
    });
    assert.deepEqual(toProfilePatch({ firstName: "Ada", lastName: " Byron " }, saved), {
      lastName: "Byron",
    });
    assert.equal(toProfilePatch({ firstName: " Ada ", lastName: "  " }, saved), null);
  });

  test("leaves out a part that is saved and unchanged, on either side", () => {
    const both = { firstName: "Ada", lastName: "Byron" };
    assert.deepEqual(toProfilePatch({ firstName: "Grace", lastName: "Byron" }, both), {
      firstName: "Grace",
    });
    assert.deepEqual(toProfilePatch({ firstName: "Ada", lastName: "Lovelace" }, both), {
      lastName: "Lovelace",
    });
    assert.equal(toProfilePatch({ firstName: " Ada ", lastName: " Byron " }, both), null);
  });
});

describe("reading the settings", () => {
  test("carries the saved parts and turns the form on", async () => {
    const { result, seen } = await withCore(() => json(200, profile), () => readSettings(viewer));
    assert.deepEqual(seen.map((s) => `${s.method} ${s.path}`), ["GET /auth/me"]);
    assert.equal(result?.firstName, "Ada");
    assert.equal(result?.lastName, null);
    assert.equal(result?.name, "Ada");
    assert.equal(result?.canEditProfile, true);
  });

  for (const [name, answer] of [
    ["Core is down", () => { throw new TypeError("fetch failed"); }],
    ["Core fails", () => json(500, { detail: "boom" })],
    ["an answer without the parts", () => json(200, { ...profile, firstName: undefined })],
  ] as [string, () => Response][]) {
    test(`${name}: the page still renders, with the form off`, async () => {
      const { result } = await withCore(answer, () => readSettings(viewer));
      assert.equal(result?.canEditProfile, false);
      assert.equal(result?.name, "Session Name");
      assert.equal(result?.firstName, null);
    });
  }

  test("takes the longest name Core allows, counted in code points", async () => {
    const longest = `${"😀".repeat(255)} ${"😀".repeat(255)}`;
    const { result } = await withCore(
      () => json(200, { ...profile, name: longest }),
      () => readSettings(viewer),
    );
    assert.equal(result?.canEditProfile, true);
    assert.equal(result?.name, longest);

    const tooLong = await withCore(
      () => json(200, { ...profile, name: `${longest}😀` }),
      () => readSettings(viewer),
    );
    assert.equal(tooLong.result?.canEditProfile, false);
  });

  test("a dead session says so instead of hiding the form", async () => {
    const { error } = await withCore(() => json(401, { detail: "no" }), () => readSettings(viewer));
    assert.ok(error instanceof ApiError && error.status === 401);
  });
});

describe("saving the name", () => {
  test("sends Core the patch, once, and answers with the account as it now stands", async () => {
    const updated = { ...profile, lastName: "Byron", name: "Ada Byron" };
    const { result, seen } = await withCore(
      () => json(200, updated),
      () => saveProfile(viewer, { lastName: " Byron " }),
    );
    assert.deepEqual(seen, [{ method: "PATCH", path: "/auth/me", body: '{"lastName":"Byron"}' }]);
    assert.equal(result?.name, "Ada Byron");
    assert.equal(result?.lastName, "Byron");
  });

  test("refuses a bad body without asking Core", async () => {
    for (const input of [null, {}, { name: "Ada" }, { firstName: "" }]) {
      const { error, seen } = await withCore(() => json(200, profile), () => saveProfile(viewer, input));
      assert.ok(error instanceof ApiError && error.status === 400, JSON.stringify(input));
      assert.equal(seen.length, 0);
    }
  });

  test("keeps Core's refusal", async () => {
    const { error } = await withCore(
      () => json(503, { detail: "Try again." }),
      () => saveProfile(viewer, { firstName: "Ada" }),
    );
    assert.ok(error instanceof ApiError && error.status === 503);
  });
});

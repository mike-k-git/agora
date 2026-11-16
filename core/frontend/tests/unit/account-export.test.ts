import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import { api, ApiClientError } from "@/lib/api/client";
import { withSessionFile } from "@/lib/api/handler";
import type { AuthIdentity } from "@/lib/api/types";
import { coreExportAccount } from "@/lib/auth/core-client";
import { issueSession, SESSION_COOKIE } from "@/lib/auth/session";
import { translateServerMessage } from "@/lib/i18n/server-messages";
import { ApiError, exportAccount } from "@/lib/mock/store";

/** A file shaped as Core's `POST /auth/account-export` answers (#358). */
const coreFile = {
  schema_version: 1,
  exported_at: "2026-11-12T10:00:00.000Z",
  profile: { id: "u-1", email: "resident@example.test", firstName: null, lastName: null },
  memberships: [],
  organization_history: { admin_assignments: [], requests: [] },
  claimed_invitations: [],
  authored_motions: [],
  motion_status_transitions: [{ id: "9007199254740993", toStatus: "PUBLISHED" }],
  unit_ballots_note: "A co-owner may have cast them.",
  unit_ballots: [{ motion_id: "m-1", unit_id: "un-1", weight: 1, choice: "withdrawn", cast_at: null }],
  unit_ballot_motion_statuses: [{ motion_id: "m-1", core_status: "SEALED" }],
};
const coreText = `${JSON.stringify(coreFile, null, 2)}\n`;

type Sent = { method?: string; path: string; body: unknown; headers: Record<string, string> };

async function exportFromCore(answer: () => Response) {
  const previous = { url: process.env.AGORA_API_URL, fetch: globalThis.fetch, log: console.error };
  process.env.AGORA_API_URL = "http://core.test";
  const logged: string[] = [];
  console.error = (...args: unknown[]) => logged.push(args.join(" "));
  const sent: Sent[] = [];
  globalThis.fetch = async (input, init) => {
    sent.push({
      method: init?.method,
      path: new URL(String(input)).pathname,
      body: init?.body,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return answer();
  };

  try {
    return { sent, logged, file: await coreExportAccount("token"), error: undefined as unknown };
  } catch (error) {
    return { sent, logged, file: undefined, error };
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe("asking Core for the account's data", () => {
  test("an empty POST with the token, and the file comes back as Core wrote it", async () => {
    const { sent, logged, file, error } = await exportFromCore(() => new Response(coreText));
    assert.equal(error, undefined);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, "POST");
    assert.equal(sent[0].path, "/auth/account-export");
    assert.equal(sent[0].body, undefined, "the subject is the token's, never a body field");
    assert.equal(sent[0].headers.Authorization, "Bearer token");
    assert.equal("Content-Type" in sent[0].headers, false, "Fastify refuses an empty JSON body");
    assert.equal(file, coreText, "same text, and big ids stay strings");
    assert.equal(logged.join().includes("resident@example.test"), false);
  });

  test("a 503 says to retry, in the reader's language", async () => {
    const { error, file } = await exportFromCore(() =>
      json(503, { detail: "The account export is temporarily unavailable. Please retry." }),
    );
    assert.equal(file, undefined);
    assert.ok(error instanceof ApiError && error.status === 503);
    assert.match(translateServerMessage(error.message, "ru"), /^Экспорт данных сейчас недоступен/);
  });

  test("a dead token asks to sign in again", async () => {
    const { error } = await exportFromCore(() =>
      json(401, { detail: "Not authenticated." }, { "www-authenticate": 'Bearer error="invalid_token"' }),
    );
    assert.ok(error instanceof ApiError && error.status === 401);
    assert.match(error.message, /Sign in again/);
  });

  test("an answer that is not the export is not handed out as one", async () => {
    for (const body of [{ detail: "ok" }, { ...coreFile, schema_version: 2 }, [coreFile]]) {
      const { error, file } = await exportFromCore(() => json(200, body));
      assert.equal(file, undefined);
      assert.ok(error instanceof ApiError && error.status === 502);
    }
  });
});

describe("the demo store's export", () => {
  const identity: AuthIdentity = {
    userId: "a-alex",
    name: "Alex Mercer",
    email: "owner@agora.test",
    panel: "resident",
    activeOrgId: null,
    activeUnitId: null,
    memberships: [],
  };

  test("has Core's keys and never the password", () => {
    const file = exportAccount(identity);
    assert.equal(file.schema_version, 1);
    for (const key of Object.keys(coreFile)) assert.ok(key in file, key);
    assert.equal(JSON.stringify(file).includes("demo1234"), false);
  });

  test("an account the store no longer has gets no file", () => {
    assert.throws(() => exportAccount({ ...identity, userId: "a-gone" }), (error: unknown) =>
      error instanceof ApiError && error.status === 401,
    );
  });
});

describe("the BFF answer that is a file", () => {
  const jar = new Map<string, string>();
  const identity: AuthIdentity = {
    userId: "11111111-1111-4111-8111-111111111111",
    name: null,
    email: "resident@example.test",
    panel: "resident",
    activeOrgId: null,
    activeUnitId: null,
    memberships: [],
  };

  beforeEach(() => {
    jar.clear();
    (globalThis as { testCookies?: Map<string, string> }).testCookies = jar;
  });
  afterEach(() => {
    delete (globalThis as { testCookies?: Map<string, string> }).testCookies;
  });

  test("without a session: 401, and nothing stored", async () => {
    let asked = false;
    const response = await withSessionFile("x.json", async () => {
      asked = true;
      return "{}";
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(asked, false);
  });

  test("with a session and no building: an attachment that is never stored", async () => {
    await issueSession(identity, null);
    assert.ok(jar.has(SESSION_COOKIE));
    const response = await withSessionFile("agora-account-export.json", async (who) => {
      assert.equal(who.userId, identity.userId);
      return coreText;
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(
      response.headers.get("content-disposition"),
      'attachment; filename="agora-account-export.json"',
    );
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(await response.text(), coreText);
  });

  test("a refusal keeps its status and is not stored either", async () => {
    await issueSession(identity, null);
    const previous = console.error;
    console.error = () => {};
    try {
      const response = await withSessionFile("x.json", async () => {
        throw new ApiError(503, "The account export is temporarily unavailable. Please retry.");
      });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.match((await response.json()).detail, /temporarily unavailable/);
    } finally {
      console.error = previous;
    }
  });
});

describe("the browser side of the download", () => {
  test("a refusal reads as Core's sentence, a network failure as unreachable", async () => {
    const previous = globalThis.fetch;
    try {
      globalThis.fetch = async () => json(503, { detail: "Try later." });
      await assert.rejects(api.exportAccount(), (error: unknown) =>
        error instanceof ApiClientError && error.status === 503 && error.message === "Try later.",
      );

      globalThis.fetch = async () => {
        throw new TypeError("fetch failed");
      };
      await assert.rejects(api.exportAccount(), (error: unknown) =>
        error instanceof ApiClientError && error.status === 0,
      );

      globalThis.fetch = async () => new Response(coreText);
      assert.equal(await (await api.exportAccount()).text(), coreText);
    } finally {
      globalThis.fetch = previous;
    }
  });
});

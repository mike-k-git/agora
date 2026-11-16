import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { z } from "zod";

import { en } from "@/lib/i18n/en";
import { describeErasureFailure } from "@/lib/auth/account-erasure";
import { coreEraseAccount, coreLogin } from "@/lib/auth/core-client";
import { UpstreamUnreachableError } from "@/lib/api/upstream";
import { en as t } from "@/lib/i18n/en";
import { ApiError, ErasureRefusedError } from "@/lib/mock/store";
import { accountErasureFormSchema } from "@/lib/schemas/account-erasure";

type Sent = { method?: string; path: string; body?: string; auth?: string };

/** One call against a fake Core, answered as the real one answered on 2026-11-03. */
async function withCore(answer: () => Response) {
  const previous = { url: process.env.AGORA_API_URL, fetch: globalThis.fetch, log: console.error };
  process.env.AGORA_API_URL = "http://core.test";
  const logged: string[] = [];
  console.error = (...args: unknown[]) => logged.push(args.join(" "));
  const sent: Sent[] = [];
  globalThis.fetch = async (input, init) => {
    sent.push({
      method: init?.method,
      path: new URL(String(input)).pathname,
      body: init?.body as string,
      auth: (init?.headers as Record<string, string>)?.Authorization,
    });
    return answer();
  };

  try {
    await coreEraseAccount("token", "the-password-1");
    return { sent, logged, error: undefined as unknown };
  } catch (error) {
    return { sent, logged, error };
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe("asking Core to erase an account", () => {
  test("a 204 is success, and the password goes only in the body", async () => {
    const { sent, logged, error } = await withCore(() => new Response(null, { status: 204 }));
    assert.equal(error, undefined);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], {
      method: "POST",
      path: "/auth/account-erasure",
      body: '{"password":"the-password-1"}',
      auth: "Bearer token",
    });
    assert.equal(logged.join().includes("the-password-1"), false);
  });

  test("a wrong password has no WWW-Authenticate, so the session is still fine", async () => {
    const { error } = await withCore(() =>
      json(401, { detail: "Account erasure could not be authorized." }),
    );
    assert.ok(error instanceof ErasureRefusedError);
    assert.match(describeErasureFailure(error) ?? "", /could not delete/);
  });

  test("a dead token has WWW-Authenticate, so it asks to sign in again", async () => {
    const { error } = await withCore(() =>
      json(401, { detail: "Not authenticated." }, {
        "www-authenticate": 'Bearer realm="agora-core", error="invalid_token"',
      }),
    );
    assert.equal(error instanceof ErasureRefusedError, false);
    assert.ok(error instanceof ApiError && error.status === 401);
    assert.match(describeErasureFailure(error) ?? "", /Sign in again/);
  });

  test("a password Core's rules refuse reads as a wrong one", async () => {
    const { error } = await withCore(() => json(400, { detail: "The request contains invalid input." }));
    assert.match(describeErasureFailure(error) ?? "", /could not delete/);
  });

  test("Core's 503 is a refusal, in its own words", async () => {
    const { error } = await withCore(() => json(503, { detail: "Try again." }));
    assert.match(describeErasureFailure(error) ?? "", /Try again/);
  });

  test("no answer, or another 5xx, may follow a commit: the outcome is unknown", async () => {
    const lost = await withCore(() => {
      throw new TypeError("fetch failed");
    });
    assert.ok(lost.error instanceof UpstreamUnreachableError);
    assert.match(describeErasureFailure(lost.error) ?? "", /could not confirm/);

    const broken = await withCore(() => json(500, { detail: "duplicate key in users_pkey" }));
    const message = describeErasureFailure(broken.error) ?? "";
    assert.match(message, /could not confirm/);
    assert.doesNotMatch(message, /users_pkey/);
  });

  test("a schema failure is unknown too, and a programming error is not swallowed", () => {
    const zod = z.string().safeParse(1);
    assert.equal(zod.success, false);
    assert.match(describeErasureFailure(zod.error) ?? "", /could not confirm/);
    assert.equal(describeErasureFailure(new TypeError("bug")), null);
  });

  test("a 501 means nothing ran, and says so", () => {
    const message = describeErasureFailure(new ApiError(501, "not available yet"));
    assert.equal(message, "not available yet");
  });
});

test("an unchallenged 401 claims neither a wrong password nor that nothing changed", async () => {
  // What Core answers with the right password when another erasure won the lock.
  const { error } = await withCore(() =>
    json(401, { detail: "Account erasure could not be authorized." }),
  );
  const message = describeErasureFailure(error) ?? "";
  assert.doesNotMatch(message, /not correct/);
  assert.doesNotMatch(message, /Nothing was deleted/);
  assert.doesNotMatch(message, /Sign in again/);
  assert.doesNotMatch(message, /already deleted/);
  assert.match(message, /if you can, your account is still there/);
});

test("Core down before the erasure reached it: nothing reads a failed sign-in as deletion", async () => {
  // The account is untouched here. Both requests fail before Core sees them.
  const previous = { url: process.env.AGORA_API_URL, fetch: globalThis.fetch, log: console.error };
  process.env.AGORA_API_URL = "http://core.test";
  console.error = () => {};
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };

  try {
    const erasure = await coreEraseAccount("token", "the-password-1").catch((error: unknown) => error);
    assert.ok(erasure instanceof UpstreamUnreachableError);
    await assert.rejects(coreLogin("a@example.test", "the-password-1"));

    const message = describeErasureFailure(erasure) ?? "";
    assert.match(message, /could not confirm/);
    assert.match(message, /if you can, it was not deleted/);
    assert.match(message, /does not tell you either way/);
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
  }

  for (const text of [t.settings.deleteRefused, t.settings.deleteOutcomeUnknown]) {
    assert.doesNotMatch(text, /if you cannot, it was|already deleted/);
  }
});

test("only a 204 confirms the erasure", async () => {
  const replies: [string, () => Response][] = [
    ["200 JSON", () => json(200, { detail: "maintenance" })],
    ["200 HTML", () => new Response("<html>", { status: 200 })],
    ["200 empty", () => new Response(null, { status: 200 })],
    ["201", () => json(201, {})],
  ];
  for (const [name, answer] of replies) {
    const { sent, error } = await withCore(answer);
    assert.ok(error instanceof ApiError, name);
    assert.equal(sent.length, 1, name);
    assert.match(describeErasureFailure(error) ?? "", /could not confirm/, name);
  }
});

test("the form requires a password, and sets no rule of its own beyond that", () => {
  assert.equal(accountErasureFormSchema(en).safeParse({ password: "" }).success, false);
  assert.equal(accountErasureFormSchema(en).safeParse({ password: "x" }).success, true);
});

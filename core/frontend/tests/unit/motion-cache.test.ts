import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { QueryClient } from "@tanstack/query-core";

import { de } from "@/lib/i18n/de";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { api, ApiClientError, MOTION_CURSOR_HEADER, queryKeys } from "@/lib/api/client";
import {
  createDraftSaver,
  invalidateAfterMotionWrite,
  motionOutcomeUnknown,
  motionPublishFailureMessage,
  motionWriteFailureMessage,
  motionWriteNeedsReadBack,
} from "@/lib/api/motion-cache";
import {
  toCoreMotionPatchBody,
  toMotionDraftFormValues,
  type CoreMotionPatchBody,
  type MotionView,
} from "@/lib/schemas/motion-draft";

test("a motion write marks every list and detail of motions as stale", () => {
  const client = new QueryClient();
  const keys = [
    queryKeys.motions("org-a", "drafts"),
    queryKeys.motions("org-b", "active"),
    queryKeys.motion("motion-1"),
    queryKeys.motionShowroom("motion-1"),
    queryKeys.dashboard,
    queryKeys.notifications,
  ];
  for (const key of keys) client.setQueryData(key, "cached");

  invalidateAfterMotionWrite(client);

  for (const key of keys) {
    assert.equal(client.getQueryState(key)?.isInvalidated, true, String(key));
  }
  client.clear();
});

test("only a conflict or an unknown outcome reads the motion back", () => {
  for (const status of [409, 504, 0, 200, 201, 500, 502]) {
    assert.equal(motionWriteNeedsReadBack(new ApiClientError(status, "x")), true, String(status));
  }
  for (const status of [400, 401, 403, 404, 501, 503]) {
    assert.equal(motionWriteNeedsReadBack(new ApiClientError(status, "x")), false, String(status));
  }
  assert.equal(motionWriteNeedsReadBack(new Error("x")), false);
});

test("a refusal keeps its words, and an unknown outcome says so", () => {
  assert.equal(motionWriteFailureMessage(new ApiClientError(400, "Bad window."), en), "Bad window.");
  assert.equal(motionWriteFailureMessage(new ApiClientError(503, "Busy."), en), "Busy.");
  assert.match(motionWriteFailureMessage(new ApiClientError(0, "No network."), en), /could not confirm/);
  assert.equal(motionOutcomeUnknown(new Error("x")), false);
});

test("a refused publish names the timing rule only when the opening time has passed", () => {
  const refused = new ApiClientError(409, "The motion cannot be published in its current state. (409)");
  for (const t of [en, de, ru]) {
    assert.equal(motionPublishFailureMessage(refused, t, true), t.motions.form.publishRefused);
    // The same 409 also means a motion that moved on, or a draft Core cannot publish.
    assert.equal(motionPublishFailureMessage(refused, t, false), t.motions.form.publishConflict);
    assert.notEqual(t.motions.form.publishConflict, t.motions.form.publishRefused);
  }
  assert.match(en.motions.form.publishRefused, /after the moment you publish/);
  assert.match(en.motions.form.publishRefused, /30 minutes/);
  assert.doesNotMatch(en.motions.form.publishConflict, /30 minutes/);
  assert.equal(motionWriteNeedsReadBack(refused), true, "the page reads the motion back after a 409");
  // Every other failure is said as before.
  assert.equal(motionPublishFailureMessage(new ApiClientError(404, "Gone."), en, true), "Gone.");
  assert.match(motionPublishFailureMessage(new ApiClientError(0, "No network."), en, false), /could not confirm/);
});

/** A failure on the hop between the browser and the BFF, through the real client. */
async function browserFailure(answer: () => Response): Promise<unknown> {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => answer();
  try {
    return await api.saveMotionDraft("motion-1", { title: "New" }).catch((error: unknown) => error);
  } finally {
    globalThis.fetch = previous;
  }
}

test("losing the BFF's answer is an unknown outcome, through the real client", async () => {
  const lost = await browserFailure(() => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(motionOutcomeUnknown(lost), true);
  assert.equal(motionWriteNeedsReadBack(lost), true);

  const truncated = await browserFailure(() => new Response('{"id":"motion-1","ti', { status: 200 }));
  assert.ok(truncated instanceof ApiClientError);
  assert.equal(truncated.status, 200);
  assert.equal(motionOutcomeUnknown(truncated), true);

  const proxy = await browserFailure(() => new Response("<html>Bad gateway</html>", { status: 502 }));
  assert.equal(motionOutcomeUnknown(proxy), true);
});

test("a read that cannot be parsed fails with a typed error, not a SyntaxError", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html>", { status: 200 });
  try {
    const error = await api.getMotion("motion-1").catch((e: unknown) => e);
    assert.ok(error instanceof ApiClientError);
  } finally {
    globalThis.fetch = previous;
  }
});

test("the list cursor travels in a header, never in the URL", async () => {
  const previous = globalThis.fetch;
  const seen: { url: string; cursor: string | undefined }[] = [];
  globalThis.fetch = async (input, init) => {
    seen.push({
      url: String(input),
      cursor: (init?.headers as Record<string, string>)[MOTION_CURSOR_HEADER],
    });
    return new Response(JSON.stringify({ items: [], nextCursor: null }));
  };
  try {
    await api.getMotionPage({ organizationId: "org", scope: "drafts", cursor: "secret-cursor" });
    await api.getMotionPage({ organizationId: "org", scope: "drafts" });
  } finally {
    globalThis.fetch = previous;
  }
  assert.equal(seen[0].url.includes("secret-cursor"), false);
  assert.equal(seen[0].cursor, "secret-cursor");
  assert.equal(seen[1].cursor, undefined);
});

describe("saving against the copy the form opened with", () => {
  const opened: MotionView = {
    id: "motion-1",
    orgId: "org-a",
    orgName: null,
    title: "Bike rack",
    description: "Install a rack.",
    status: "DRAFT",
    voteType: "OWNER_VOTING",
    quorumPercent: "50",
    passingPercent: "50",
    opensAt: "2027-01-01T10:00:00.000Z",
    closesAt: "2027-01-01T11:00:00.000Z",
    publishedAt: null,
    isEditableDraft: true,
  };

  test("a retry after read-back leaves a colleague's schedule alone", async () => {
    const sent: CoreMotionPatchBody[] = [];
    const send = async (_id: string, body: CoreMotionPatchBody) => {
      sent.push(body);
      if (sent.length === 1) throw new ApiClientError(504, "unknown");
      return { ...opened, ...body };
    };
    const save = createDraftSaver(opened, send);
    const typed = { ...toMotionDraftFormValues(opened), title: "New title" };

    await assert.rejects(save(typed));
    // A colleague moved closesAt to 12:00 in between, and the page read that back.
    // This form still holds 11:00, because that is what it opened with.
    await save(typed);

    assert.deepEqual(sent, [{ title: "New title" }, { title: "New title" }]);
  });

  test("the old way, comparing against the read-back, would have overwritten it", () => {
    const readBack = { ...opened, closesAt: "2027-01-01T12:00:00.000Z" };
    const typed = { ...toMotionDraftFormValues(opened), title: "New title" };
    assert.equal(toCoreMotionPatchBody(typed, readBack)?.closesAt, "2027-01-01T11:00:00.000Z");
  });

  test("nothing changed is no request", async () => {
    let calls = 0;
    const save = createDraftSaver(opened, async () => {
      calls += 1;
    });
    assert.equal(await save(toMotionDraftFormValues(opened)), null);
    assert.equal(calls, 0);
  });
});

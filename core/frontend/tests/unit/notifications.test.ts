import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { markRead, readNotificationPage, toAppNotification } from "@/lib/api/notifications";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { ApiError } from "@/lib/mock/store";
import { notificationListView } from "@/lib/notifications/list-view";
import {
  createReadQueue,
  inBatches,
  outcomeOf,
  READ_QUEUE_DELAY_MS,
  type SendOutcome,
} from "@/lib/notifications/read-queue";

const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "33333333-3333-4333-8333-333333333333";

const viewer: ScopedViewer = {
  userId: "11111111-1111-4111-8111-111111111111",
  name: null,
  email: "resident@example.test",
  panel: "resident",
  role: "resident",
  memberships: [{ orgId: ORG, orgName: "Sonnenhof 12", orgAddress: null, isAdmin: false, units: [] }],
} as ScopedViewer;

/** One notice as Core's `publicationNoticeSchema` serves it (#345). */
function notice(id: string, organizationId = ORG, readAt: string | null = null) {
  return {
    id,
    type: "MOTION_PUBLISHED" as const,
    motionId: "44444444-4444-4444-8444-444444444444",
    motionTitle: "Replace the roof",
    membershipId: "55555555-5555-4555-8555-555555555555",
    organizationId,
    unitId: "66666666-6666-4666-8666-666666666666",
    createdAt: "2026-11-12T10:00:00.000000Z",
    readAt,
  };
}

type Sent = { method?: string; url: string; body?: string; auth?: string };

async function againstCore<T>(answer: () => Response, run: () => Promise<T>) {
  const previous = { url: process.env.AGORA_API_URL, fetch: globalThis.fetch, log: console.error };
  process.env.AGORA_API_URL = "http://core.test";
  console.error = () => {};
  const sent: Sent[] = [];
  globalThis.fetch = async (input, init) => {
    sent.push({
      method: init?.method,
      url: String(input),
      body: init?.body as string | undefined,
      auth: (init?.headers as Record<string, string>)?.Authorization,
    });
    return answer();
  };
  try {
    return { sent, value: await run(), error: undefined as unknown };
  } catch (error) {
    return { sent, value: undefined, error };
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("reading Core's notices", () => {
  test("a page becomes the app's notices, read state and link included", async () => {
    const page = {
      items: [notice("n-1"), notice("n-2", ORG, "2026-11-12T11:00:00.000000Z")],
      nextCursor: "next/page",
    };
    const { sent, value } = await againstCore(() => json(200, page), () =>
      readNotificationPage(viewer, null),
    );
    assert.equal(new URL(sent[0].url).pathname, "/notifications");
    assert.equal(new URL(sent[0].url).search, "");
    assert.equal(value?.nextCursor, "next/page");
    assert.deepEqual(
      value?.items.map((n) => [n.id, n.title, n.read, n.href, n.org.name, n.body]),
      [
        ["n-1", "Replace the roof", false, "/motions/44444444-4444-4444-8444-444444444444", "Sonnenhof 12", ""],
        ["n-2", "Replace the roof", true, "/motions/44444444-4444-4444-8444-444444444444", "Sonnenhof 12", ""],
      ],
    );
  });

  test("the cursor goes back as Core gave it, encoded", async () => {
    const { sent } = await againstCore(() => json(200, { items: [], nextCursor: null }), () =>
      readNotificationPage(viewer, "a+b/c"),
    );
    assert.equal(new URL(sent[0].url).searchParams.get("cursor"), "a+b/c");
  });

  test("a notice from a building outside the scope is left out, and the cursor kept", async () => {
    const { value } = await againstCore(
      () => json(200, { items: [notice("n-1"), notice("n-x", OTHER_ORG)], nextCursor: "more" }),
      () => readNotificationPage(viewer, null),
    );
    assert.deepEqual(value?.items.map((n) => n.id), ["n-1"]);
    assert.equal(value?.nextCursor, "more");
    assert.equal(toAppNotification(viewer, notice("n-x", OTHER_ORG)), null);
  });

  test("a page that is not Core's shape is a 502, not half a list", async () => {
    for (const body of [
      [notice("n-1")],
      { items: [{ ...notice("n-1"), extra: true }], nextCursor: null },
      { items: [{ ...notice("n-1"), type: "VOTING_OPENED" }], nextCursor: null },
    ]) {
      const { error } = await againstCore(() => json(200, body), () =>
        readNotificationPage(viewer, null),
      );
      assert.ok(error instanceof ApiError && error.status === 502);
    }
  });
});

describe("marking notices read in Core", () => {
  test("one POST with the ids, and a 204 is success", async () => {
    const { sent, value, error } = await againstCore(
      () => new Response(null, { status: 204 }),
      () => markRead(viewer, ["n-1", "n-2"]),
    );
    assert.equal(error, undefined);
    assert.equal(value, null);
    assert.equal(sent[0].method, "POST");
    assert.equal(new URL(sent[0].url).pathname, "/notifications/read");
    assert.equal(sent[0].body, '{"notificationIds":["n-1","n-2"]}');
  });

  test("Core's 404 for the batch stays a 404", async () => {
    const { error } = await againstCore(
      () => json(404, { detail: "The notification was not found." }),
      () => markRead(viewer, ["n-1"]),
    );
    assert.ok(error instanceof ApiError && error.status === 404);
  });
});

/** A queue with a hand-run timer and memory storage. */
function harness(answers: SendOutcome[] = []) {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  const sent: { ids: string[]; keepalive: boolean }[] = [];
  let timer: { run: () => void; ms: number } | null = null;
  const make = () =>
    createReadQueue({
      storage,
      key: "reads:u-1",
      send: async (ids, keepalive) => {
        sent.push({ ids, keepalive });
        return answers.shift() ?? "ok";
      },
      setTimer: (run, ms) => (timer = { run, ms }),
      clearTimer: () => (timer = null),
    });
  return {
    store,
    sent,
    make,
    fire: async () => {
      const due = timer;
      timer = null;
      due?.run();
      await new Promise((resolve) => setImmediate(resolve));
    },
    timer: () => timer,
  };
}

describe("the queue of opened notices", () => {
  test("an opened notice reads as read at once, and goes out ten seconds later", async () => {
    const h = harness();
    const queue = h.make();
    queue.add("n-1");
    queue.add("n-2");
    queue.add("n-1");
    assert.deepEqual([...queue.pending()], ["n-1", "n-2"]);
    assert.equal(h.sent.length, 0);
    assert.equal(h.timer()?.ms, READ_QUEUE_DELAY_MS);

    await h.fire();
    assert.deepEqual(h.sent, [{ ids: ["n-1", "n-2"], keepalive: false }]);
    assert.equal(queue.pending().size, 0);
    assert.equal(h.store.size, 0, "nothing left to resend");
  });

  test("the fiftieth goes out at once, in one batch", async () => {
    const h = harness();
    const queue = h.make();
    for (let i = 0; i < 50; i += 1) queue.add(`n-${i}`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].ids.length, 50);
  });

  test("it survives a reload, and leaving sends it with keepalive", async () => {
    const h = harness();
    h.make().add("n-1");
    assert.equal(h.store.get("reads:u-1"), '["n-1"]');

    const reloaded = h.make();
    assert.deepEqual([...reloaded.pending()], ["n-1"], "still shown read after a reload");
    await reloaded.flush(true);
    assert.deepEqual(h.sent, [{ ids: ["n-1"], keepalive: true }]);
  });

  test("a refused batch is dropped, and the list is read again", async () => {
    const h = harness(["rejected"]);
    const queue = h.make();
    const outcomes: SendOutcome[] = [];
    queue.onOutcome((outcome) => outcomes.push(outcome));
    queue.add("n-gone");
    await queue.flush();
    assert.equal(queue.pending().size, 0);
    assert.deepEqual(outcomes, ["rejected"]);
  });

  test("a refused batch drops only its own ids; one opened while it was out stays", async () => {
    // Review on #360: Core's 404 covers the ids of that request and no others.
    const store = new Map<string, string>();
    const sent: string[][] = [];
    let answer!: (outcome: SendOutcome) => void;
    const queue = createReadQueue({
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
        removeItem: (k) => void store.delete(k),
      },
      key: "reads:u-1",
      send: (ids) => {
        sent.push(ids);
        return sent.length === 1
          ? new Promise<SendOutcome>((resolve) => (answer = resolve))
          : Promise.resolve("ok");
      },
      setTimer: () => null,
      clearTimer: () => {},
    });
    const outcomes: SendOutcome[] = [];
    queue.onOutcome((outcome) => outcomes.push(outcome));

    queue.add("n-gone");
    const flushing = queue.flush();
    queue.add("n-new");
    assert.deepEqual([...queue.pending()], ["n-gone", "n-new"]);

    answer("rejected");
    await flushing;
    assert.deepEqual(sent, [["n-gone"], ["n-new"]], "the unsent one still goes out");
    assert.equal(queue.pending().size, 0);
    assert.deepEqual(outcomes, ["rejected"], "the list is read again");
  });

  test("a refused batch with nothing else queued keeps nothing", async () => {
    const h = harness(["rejected"]);
    const queue = h.make();
    queue.add("n-gone");
    queue.add("n-also");
    await queue.flush();
    assert.equal(queue.pending().size, 0);
    assert.equal(h.store.size, 0);
  });

  test("a batch that did not settle stays for the next try", async () => {
    const h = harness(["failed"]);
    const queue = h.make();
    queue.add("n-1");
    await queue.flush();
    assert.deepEqual([...queue.pending()], ["n-1"]);
    await queue.flush();
    assert.equal(queue.pending().size, 0);
  });

  test("ids marked another way are not sent again", () => {
    const h = harness();
    const queue = h.make();
    let changes = 0;
    queue.subscribe(() => (changes += 1));
    queue.add("n-1");
    queue.add("n-2");
    queue.forget(["n-1", "n-9"]);
    queue.forget(["n-9"]);
    assert.deepEqual([...queue.pending()], ["n-2"]);
    assert.equal(changes, 3);
  });

  test("storage that holds something else starts the queue empty", () => {
    const h = harness();
    h.store.set("reads:u-1", "{not json");
    assert.equal(h.make().pending().size, 0);
    h.store.set("reads:u-1", '{"a":1}');
    assert.equal(h.make().pending().size, 0);
    h.store.set("reads:u-1", '["n-1", 7, "", "n-1"]');
    assert.deepEqual([...h.make().pending()], ["n-1"]);
  });
});

test("mark all goes out in Core-sized batches", () => {
  const ids = Array.from({ length: 120 }, (_, i) => `n-${i}`);
  assert.deepEqual(inBatches(ids).map((batch) => batch.length), [50, 50, 20]);
  assert.deepEqual(inBatches([]), []);
});

test("what a status means to the queue", () => {
  assert.equal(outcomeOf(204), "ok");
  assert.equal(outcomeOf(200), "ok");
  assert.equal(outcomeOf(404), "rejected");
  assert.equal(outcomeOf(400), "rejected");
  assert.equal(outcomeOf(401), "failed");
  assert.equal(outcomeOf(503), "failed");
});

describe("the list on the notifications page", () => {
  test("an empty first page with a cursor still offers Load more, and is not 'no notifications'", async () => {
    // Review on #360: Core's first page can hold only other buildings' notices.
    const first = await againstCore(
      () => json(200, { items: [notice("n-x", OTHER_ORG)], nextCursor: "more" }),
      () => readNotificationPage(viewer, null),
    );
    assert.ok(first.value);
    let view = notificationListView([first.value]);
    assert.deepEqual(view, { items: [], empty: false, canLoadMore: true });

    const second = await againstCore(
      () => json(200, { items: [notice("n-1")], nextCursor: null }),
      () => readNotificationPage(viewer, "more"),
    );
    assert.ok(second.value);
    view = notificationListView([first.value, second.value]);
    assert.deepEqual(view.items.map((n) => n.id), ["n-1"]);
    assert.equal(view.empty, false);
    assert.equal(view.canLoadMore, false);
  });

  test("no notices and no next page is the empty state; nothing read yet is not", () => {
    assert.deepEqual(notificationListView([{ items: [], nextCursor: null }]), {
      items: [],
      empty: true,
      canLoadMore: false,
    });
    assert.equal(notificationListView(undefined).empty, false);
  });
});

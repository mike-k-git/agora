import assert from "node:assert/strict";
import test from "node:test";

import {
  browserStorage,
  eraseThenForgetBallots,
  forgetAllBallots,
  forgetBallot,
  parseBallots,
  readBallots,
  readBallotsRaw,
  rememberBallot,
  subscribeBallots,
} from "@/lib/ballot-memory";

/** A Storage stand-in: a map, with the parts of the interface the module uses. */
function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const hash = "a".repeat(64);
const at = "2026-11-27T09:41:00.000Z";

test("a confirmed ballot is remembered per account, motion and unit, and replaced by the next", () => {
  const storage = memoryStorage();
  rememberBallot(storage, "User-1", "Motion-1", "Unit-A", { choice: "yes", leafHash: hash, at });
  assert.deepEqual(readBallots(storage, "user-1", "motion-1"), {
    "unit-a": { choice: "yes", leafHash: hash, at },
  });

  rememberBallot(storage, "user-1", "motion-1", "unit-a", { choice: "no", leafHash: "b".repeat(64), at });
  assert.equal(readBallots(storage, "user-1", "motion-1")["unit-a"]?.choice, "no");

  // Another account in the same browser, or another motion, sees nothing of it.
  assert.deepEqual(readBallots(storage, "user-2", "motion-1"), {});
  assert.deepEqual(readBallots(storage, "user-1", "motion-2"), {});
});

test("a withdrawn ballot is forgotten, and the last one takes the entry with it", () => {
  const storage = memoryStorage();
  rememberBallot(storage, "u", "m", "a", { choice: "yes", leafHash: hash, at });
  rememberBallot(storage, "u", "m", "b", { choice: "no", leafHash: hash, at });
  forgetBallot(storage, "u", "m", "a");
  assert.deepEqual(Object.keys(readBallots(storage, "u", "m")), ["b"]);
  forgetBallot(storage, "u", "m", "b");
  assert.equal(readBallotsRaw(storage, "u", "m"), null);
});

test("signing out forgets every ballot of every account, and nothing else", () => {
  const storage = memoryStorage({ "agora:theme": "dark" });
  rememberBallot(storage, "u1", "m1", "a", { choice: "yes", leafHash: hash, at });
  rememberBallot(storage, "u2", "m2", "b", { choice: "no", leafHash: hash, at });
  forgetAllBallots(storage);
  assert.deepEqual([...storage.map.keys()], ["agora:theme"]);
});

test("a successful account erasure forgets the ballots, a failed one keeps them", async () => {
  const storage = memoryStorage();
  rememberBallot(storage, "u1", "m1", "a", { choice: "yes", leafHash: hash, at });

  const refused = await eraseThenForgetBallots(async () => ({ ok: false }), storage);
  assert.equal(refused.ok, false);
  assert.equal(readBallots(storage, "u1", "m1").a?.choice, "yes", "the account still exists");

  const erased = await eraseThenForgetBallots(async () => ({ ok: true }), storage);
  assert.equal(erased.ok, true);
  assert.deepEqual(readBallots(storage, "u1", "m1"), {});
});

test("anything unreadable counts as nothing remembered", () => {
  assert.deepEqual(parseBallots(null), {});
  assert.deepEqual(parseBallots("not json"), {});
  assert.deepEqual(parseBallots(JSON.stringify({ a: { choice: "maybe", leafHash: hash, at } })), {});
  assert.deepEqual(parseBallots(JSON.stringify({ a: { choice: "yes", leafHash: "short", at } })), {});
  assert.deepEqual(parseBallots(JSON.stringify({ a: { choice: "yes", leafHash: hash, at, extra: 1 } })), {});
});

test("storage that is missing or refuses is no error", () => {
  const refusing = {
    length: 1,
    key: () => {
      throw new Error("blocked");
    },
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  for (const storage of [null, refusing]) {
    assert.doesNotThrow(() => rememberBallot(storage, "u", "m", "a", { choice: "yes", leafHash: hash, at }));
    assert.deepEqual(readBallots(storage, "u", "m"), {});
    assert.doesNotThrow(() => forgetBallot(storage, "u", "m", "a"));
    assert.doesNotThrow(() => forgetAllBallots(storage));
  }
  // Outside a browser there is no storage and nothing to subscribe to.
  assert.equal(browserStorage(), null);
  assert.equal(typeof subscribeBallots(() => {}), "function");
});

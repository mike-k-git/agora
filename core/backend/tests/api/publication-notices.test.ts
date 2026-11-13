import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthService } from "../../src/modules/auth/service";
import type { MotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";
import { decodeNoticeCursor, encodeNoticeCursor } from "../../src/modules/notifications/schema";

const actor = "11111111-1111-4111-8111-111111111111";
const position = { at: "2026-11-08T12:34:56.123456Z", id: "22222222-2222-4222-8222-222222222222" };
test("notice cursor preserves native microseconds and actor context", () => {
  assert.deepEqual(decodeNoticeCursor(encodeNoticeCursor(actor, position), actor), position);
});
test("notice cursor rejects other actors, malformed, oversized and unknown-version navigation", () => {
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  for (const token of ["", "not+a+cursor", "a".repeat(513), encodeNoticeCursor(actor, position) + "=",
    encode({ v: 2, actor, ...position }), encode({ v: 1, actor, ...position, extra: true }),
    encode({ v: 1, actor, at: "2026-02-30T00:00:00.000000Z", id: position.id }),
    encode({ v: 1, actor, at: "0000-01-01T00:00:00.000000Z", id: position.id }),
    encode({ v: 1, actor: position.id, ...position }),
  ]) assert.throws(() => decodeNoticeCursor(token, actor), { statusCode: 400, message: "The request contains invalid input." });
});
test("normal Core app has no notification candidate registration or runtime importer", async () => {
  const app = buildMotionCatalogTestApp({} as AuthService, {} as MotionCatalogRepository, { registered: false });
  try {
    assert.equal((await app.inject({ method: "GET", url: "/notifications" })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/notifications/read", payload: { notificationIds: [position.id] } })).statusCode, 404);
    for (const file of ["app.ts", "index.ts"]) {
      assert.doesNotMatch(readFileSync(resolve(__dirname, `../../src/${file}`), "utf8"), /modules\/notifications/u);
    }
  } finally { await app.close(); }
});

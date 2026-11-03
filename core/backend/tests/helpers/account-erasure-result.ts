import assert from "node:assert/strict";

import type { ErasedAccountNoticeContext } from "../../src/modules/auth/repository";

/** Successful repository erasure now carries ephemeral post-commit notice context. */
export function assertAccountErased(value: unknown): asserts value is ErasedAccountNoticeContext {
  assert.ok(value !== null && typeof value === "object");
  assert.deepEqual(Object.keys(value).sort(), ["erasedAt", "kind", "recipient"]);
  assert.ok("kind" in value && value.kind === "erased");
  assert.ok("recipient" in value && (value.recipient === null || typeof value.recipient === "string"));
  assert.ok("erasedAt" in value && value.erasedAt instanceof Date);
  assert.ok(Number.isFinite(value.erasedAt.getTime()));
}

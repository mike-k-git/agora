import { test } from "node:test";
import assert from "node:assert/strict";

import { QueryClient } from "@tanstack/query-core";

import { ApiClientError, queryKeys } from "@/lib/api/client";
import {
  invalidateAfterMotionWrite,
  motionCreateOutcomeUnknown,
  motionWriteNeedsReadBack,
} from "@/lib/api/motion-cache";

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
  for (const status of [409, 504]) {
    assert.equal(motionWriteNeedsReadBack(new ApiClientError(status, "x")), true, String(status));
  }
  for (const status of [400, 401, 404, 501, 503, 0]) {
    assert.equal(motionWriteNeedsReadBack(new ApiClientError(status, "x")), false, String(status));
  }
  assert.equal(motionWriteNeedsReadBack(new Error("x")), false);
});

test("a create has an unknown outcome only on a 504", () => {
  assert.equal(motionCreateOutcomeUnknown(new ApiClientError(504, "x")), true);
  assert.equal(motionCreateOutcomeUnknown(new ApiClientError(503, "x")), false);
  assert.equal(motionCreateOutcomeUnknown(new Error("x")), false);
});

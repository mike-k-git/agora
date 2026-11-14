import { test } from "node:test";
import assert from "node:assert/strict";

import { claimUrl, inviteFromHash } from "@/lib/invites";

test("claim links use the join route and encode the invite token", () => {
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: "https://agora.example" } },
  });

  try {
    assert.equal(
      claimUrl("token with/slash"),
      "https://agora.example/join#invite=token%20with%2Fslash",
    );
  } finally {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    }
  }
});

test("the invite token is read back from the link's fragment, and nothing else is", () => {
  assert.equal(inviteFromHash("#invite=token%20with%2Fslash"), "token with/slash");
  assert.equal(inviteFromHash("#other=1&invite=abc"), "abc");
  assert.equal(inviteFromHash("#invite="), null);
  assert.equal(inviteFromHash("#claim"), null);
  assert.equal(inviteFromHash(""), null);
  assert.equal(inviteFromHash("?invite=abc"), null, "the query is no longer read");
});

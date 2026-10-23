import { test } from "node:test";
import assert from "node:assert/strict";

import { claimUrl } from "@/lib/invites";

test("claim links use the join route and encode the invite token", () => {
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: "https://agora.example" } },
  });

  try {
    assert.equal(
      claimUrl("token with/slash"),
      "https://agora.example/join?invite=token%20with%2Fslash",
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

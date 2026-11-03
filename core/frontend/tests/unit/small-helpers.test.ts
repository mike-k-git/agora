import { test } from "node:test";
import assert from "node:assert/strict";

import { cn } from "@/lib/utils";

test("cn merges class names", () => {
  assert.equal(cn("px-2", false && "hidden", "px-4"), "px-4");
});

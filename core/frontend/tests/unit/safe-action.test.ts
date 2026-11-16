import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { safe } from "@/lib/auth/safe-action";

type Result = { ok: true; sum: number } | { ok: false; message: string };

const refused: Result = { ok: false, message: "refused" };

describe("safe", () => {
  test("passes the action's own answer through, refusals included", async () => {
    const ok = safe(
      async (a: number, b: number): Promise<Result> => ({ ok: true, sum: a + b }),
      () => refused,
    );
    assert.deepEqual(await ok(2, 3), { ok: true, sum: 5 });

    const no = safe(
      async (): Promise<Result> => ({ ok: false, message: "wrong password" }),
      () => refused,
    );
    assert.deepEqual(await no(), { ok: false, message: "wrong password" });
  });

  test("resolves to the refusal when the call throws, as on nginx's 429", async () => {
    const blocked = safe(async () => {
      throw new Error("An unexpected response was received from the server.");
    }, () => refused);
    assert.deepEqual(await blocked(), refused);
  });
});

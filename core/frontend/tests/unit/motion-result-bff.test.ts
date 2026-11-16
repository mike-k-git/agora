import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { coreExample } from "./core-contract.ts";
import {
  handleReceipt,
  handleReceiptUnits,
  handleResult,
  readReceipt,
  readReceiptUnits,
  readResult,
  receiptResponse,
  receiptUnitsResponse,
  resultResponse,
} from "@/lib/api/motion-result";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { RESULT_ERRORS } from "@/lib/schemas/motion-result";
import { en as t } from "@/lib/i18n/en";

const MOTION = "11111111-1111-4111-8111-111111111111";
const UNIT = "22222222-2222-4222-8222-222222222222";
const RESULT = coreExample("## GET /motions/:motionId/result") as Record<string, unknown>;
const UNITS = coreExample("## GET /motions/:motionId/receipt-units") as Record<string, unknown>;
const FIXTURE = JSON.parse(
  readFileSync(new URL("./fixtures/receipt-3-units.json", import.meta.url), "utf8"),
);

const viewer: ScopedViewer = {
  userId: "user-1",
  name: null,
  email: "owner@example.test",
  panel: "resident",
  role: "resident",
  memberships: [],
};

type Seen = { method: string; path: string; body: string | undefined };

async function withCore<T>(
  answer: () => Response,
  run: () => Promise<T>,
): Promise<{ seen: Seen[]; logged: string[]; result: T | undefined; error: unknown }> {
  const previous = {
    url: process.env.AGORA_API_URL,
    mock: process.env.USE_MOCK_DATA,
    fetch: globalThis.fetch,
    log: console.error,
  };
  process.env.AGORA_API_URL = "http://core.test";
  delete process.env.USE_MOCK_DATA;

  const seen: Seen[] = [];
  const logged: string[] = [];
  console.error = (...parts: unknown[]) => logged.push(parts.join(" "));
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    seen.push({
      method: init?.method ?? "GET",
      path: url.pathname + url.search,
      body: init?.body as string | undefined,
    });
    return answer();
  };

  try {
    return { seen, logged, result: await run(), error: undefined };
  } catch (error) {
    return { seen, logged, result: undefined, error };
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.log;
    if (previous.url === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previous.url;
    if (previous.mock !== undefined) process.env.USE_MOCK_DATA = previous.mock;
  }
}

test("a 200 whose body does not parse gives resultUnavailable", async () => {
  const { result, seen } = await withCore(
    () => Response.json({ ...RESULT, status: "OPEN" }, { status: 200 }),
    () => readResult(viewer, MOTION),
  );
  assert.equal(result, "resultUnavailable");
  assert.equal(seen[0].path, `/motions/${MOTION}/result`);
});

test("Core's example gives the same value", async () => {
  const { result } = await withCore(
    () => Response.json(RESULT, { status: 200 }),
    () => readResult(viewer, MOTION),
  );
  assert.deepEqual(result, RESULT);
});

for (const [key, failure] of Object.entries(RESULT_ERRORS)) {
  test(`${key} gives ${failure}`, async () => {
    const [status, rest] = key.split(" ");
    const [outcome, errorCode] = rest.split("/");
    const { result } = await withCore(
      () => Response.json({ outcome, errorCode }, { status: Number(status) }),
      () => readResult(viewer, MOTION),
    );
    assert.equal(result, failure);
  });
}

test("400 gives invalid", async () => {
  const { result } = await withCore(
    () => Response.json({ detail: "" }, { status: 400 }),
    () => readResult(viewer, MOTION),
  );
  assert.equal(result, "invalid");
});

test("401 gives signIn", async () => {
  const { result } = await withCore(
    () => Response.json({ detail: "" }, { status: 401 }),
    () => readResult(viewer, MOTION),
  );
  assert.equal(result, "signIn");
});

test("404 without code gives notBuilt", async () => {
  const { result } = await withCore(
    () => Response.json(null, { status: 404 }),
    () => readResult(viewer, MOTION),
  );
  assert.equal(result, "notBuilt");
});

test("a lost connection gives resultUnavailable", async () => {
  const { result } = await withCore(
    () => {
      throw new TypeError("fetch failed");
    },
    () => readResult(viewer, MOTION),
  );
  assert.equal(result, "resultUnavailable");
});

function assertPrivate(response: Response) {
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("vary"), "Cookie");
}

test("resultResponse gives Core's example with 200, private", async () => {
  const { result: response } = await withCore(
    () => Response.json(RESULT, { status: 200 }),
    () => resultResponse(viewer, MOTION),
  );
  assert.equal(response?.status, 200);
  assert.deepEqual(await response.json(), RESULT);
  assertPrivate(response);
});

test("resultResponse gives 409 with the noResult detail, private", async () => {
  const { result: response, logged } = await withCore(
    () => Response.json({ outcome: "refused", errorCode: "no_result" }, { status: 409 }),
    () => resultResponse(viewer, MOTION),
  );
  assert.equal(response?.status, 409);
  assert.deepEqual(await response.json(), { detail: t.results.failure.noResult });
  assertPrivate(response);
  assert.deepEqual(logged, []);
});

test("handleResult rejects a bad ID before Core", async () => {
  const { result: response, seen } = await withCore(
    () => Response.json(RESULT, { status: 200 }),
    () => handleResult("../x"),
  );
  assert.ok(response);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { detail: t.results.failure.invalid });
  assertPrivate(response);
  assert.equal(seen.length, 0);
});

test("handleResult without a session is a 401 before Core", async () => {
  const { result: response, seen } = await withCore(
    () => Response.json(RESULT, { status: 200 }),
    () => handleResult(MOTION),
  );
  assert.ok(response);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { detail: t.results.failure.signIn });
  assertPrivate(response);
  assert.equal(seen.length, 0);
});

test("Core's units example gives the same value", async () => {
  const { result } = await withCore(
    () => Response.json(UNITS, { status: 200 }),
    () => readReceiptUnits(viewer, MOTION),
  );
  assert.deepEqual(result, UNITS);
});

test("a units body that does not parse", async () => {
  const { result, seen } = await withCore(
    () => Response.json({ units: [] }, { status: 200 }),
    () => readReceiptUnits(viewer, MOTION),
  );
  assert.equal(result, "resultUnavailable");
  assert.equal(seen[0].path, `/motions/${MOTION}/receipt-units`);
});

test("a lost connection on units", async () => {
  const { result } = await withCore(
    () => {
      throw new TypeError("fetch failed");
    },
    () => readReceiptUnits(viewer, MOTION),
  );
  assert.equal(result, "resultUnavailable");
});

test("receiptUnitsResponse gives 200, private", async () => {
  const { result: response } = await withCore(
    () => Response.json(UNITS, { status: 200 }),
    () => receiptUnitsResponse(viewer, MOTION),
  );
  assert.ok(response);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), UNITS);
  assertPrivate(response);
});

test("handleReceiptUnits rejects a bad ID before Core", async () => {
  const { result: response, seen } = await withCore(
    () => Response.json(UNITS, { status: 200 }),
    () => handleReceiptUnits("../x"),
  );
  assert.ok(response);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { detail: t.results.failure.invalid });
  assertPrivate(response);
  assert.equal(seen.length, 0);
});

test("Core's receipt example gives the same value", async () => {
  const { result: response, seen } = await withCore(
    () => Response.json(FIXTURE, { status: 200 }),
    () => receiptResponse(viewer, MOTION, UNIT),
  );
  assert.ok(response);
  assert.deepEqual(await response.json(), FIXTURE);
  assertPrivate(response);
  assert.equal(seen[0].path, `/motions/${MOTION}/receipt/${UNIT}`);
});

const lowered = (v: string): string => {
  return v.toLowerCase();
};

test("a lowercase contract and writer pass", async () => {
  const { result: response } = await withCore(
    () =>
      Response.json(
        {
          ...FIXTURE,
          contract: lowered(FIXTURE.contract),
          writer: lowered(FIXTURE.writer),
        },
        { status: 200 },
      ),
    () => receiptResponse(viewer, MOTION, UNIT),
  );
  assert.ok(response);
  assert.deepEqual(await response.json(), {
    ...FIXTURE,
    contract: FIXTURE.contract.toLowerCase(),
    writer: FIXTURE.writer.toLowerCase(),
  });
});

test("a receipt without writer is a 503", async () => {
  const { writer: _writer, ...without } = FIXTURE;
  const { result: response } = await withCore(
    () => Response.json(without, { status: 200 }),
    () => receiptResponse(viewer, MOTION, UNIT),
  );
  assert.ok(response);
  assert.equal(response.status, 503);
  assertPrivate(response);
  assert.deepEqual(await response.json(), { detail: t.results.failure.receiptUnavailable });
});

test("404 no_receipt keeps its message", async () => {
  const { result: response } = await withCore(
    () => Response.json({ outcome: "refused", errorCode: "no_receipt" }, { status: 404 }),
    () => receiptResponse(viewer, MOTION, UNIT),
  );
  assert.ok(response);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { detail: t.results.failure.noReceipt });
});

test("a unit ID with a slash reaches Core escaped", async () => {
  const { result: response, seen } = await withCore(
    () => Response.json({ outcome: "refused", errorCode: "no_receipt" }, { status: 404 }),
    () => receiptResponse(viewer, MOTION, "a/b"),
  );
  assert.ok(response);
  assert.equal(seen[0].path, `/motions/${MOTION}/receipt/a%2Fb`);
});

test("a lost connection gives receipt unavailable", async () => {
  const { result } = await withCore(
    () => {
      throw new TypeError("fetch failed");
    },
    () => readReceipt(viewer, MOTION, UNIT),
  );
  assert.equal(result, "receiptUnavailable");
});

test("handleReceipt rejects a bad ID before Core", async () => {
  const { result: response, seen } = await withCore(
    () => Response.json(UNITS, { status: 200 }),
    () => handleReceipt(MOTION, "../x"),
  );
  assert.ok(response);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { detail: t.results.failure.invalid });
  assertPrivate(response);
  assert.equal(seen.length, 0);
});

test("a 503 logs the route pattern only", async () => {
  const { logged } = await withCore(
    () => Response.json({ outcome: "operator", errorCode: "receipt_unavailable" }, { status: 503 }),
    () => receiptResponse(viewer, MOTION, UNIT),
  );
  assert.deepEqual(logged, ["[result] GET /motions/:motionId/receipt/:unitId: receiptUnavailable"]);
});

test("a malformed receipt logs one line without the receipt", async () => {
  const { writer: _writer, ...without } = FIXTURE;
  const secrets = [
    FIXTURE.receipt.salt,
    FIXTURE.receipt.choice,
    FIXTURE.receipt.unit_id,
    FIXTURE.receipt.motion_id,
    MOTION,
    UNIT,
    viewer.userId,
  ];
  const { logged } = await withCore(
    () => Response.json(without, { status: 200 }),
    () => receiptResponse(viewer, MOTION, UNIT),
  );
  assert.equal(logged.length, 1);
  for (const secret of secrets) assert.ok(!logged[0].includes(secret), secret);
});

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { proxyJson } from "@/lib/api/upstream";
import { ApiError } from "@/lib/mock/store";

/** Runs one call against a fake Core, and returns how it failed. */
async function failureOf(
  answer: () => Response | Promise<Response>,
  path = "/units/unit-1",
): Promise<ApiError> {
  const previousUrl = process.env.AGORA_API_URL;
  const previousFetch = globalThis.fetch;
  const previousError = console.error;
  process.env.AGORA_API_URL = "http://core.test";
  globalThis.fetch = async () => answer();
  console.error = () => {};

  try {
    await proxyJson(path, { method: "DELETE", accessToken: "token" });
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error;
  } finally {
    globalThis.fetch = previousFetch;
    console.error = previousError;
    if (previousUrl === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previousUrl;
  }
  throw new Error("the call did not fail");
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

describe("what a failed Core call tells the person", () => {
  test("nothing answered: no connection, and no invented status", async () => {
    const error = await failureOf(() => {
      throw new TypeError("fetch failed");
    });
    assert.equal(error.status, 503);
    assert.match(error.message, /cannot reach its backend/);
    assert.doesNotMatch(error.message, /HTTP \d/);
  });

  test("a refusal keeps Core's own words and names the status", async () => {
    const error = await failureOf(() => json(409, { detail: "The unit is referenced." }));
    assert.equal(error.status, 409);
    assert.match(error.message, /^The unit is referenced\. \(HTTP 409\)/);
  });

  test("a reply that is not JSON does not crash, and still names the status", async () => {
    const error = await failureOf(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    assert.equal(error.status, 502);
    assert.match(error.message, /backend failed/);
    assert.match(error.message, /HTTP 502/);
    assert.doesNotMatch(error.message, /html/);
  });

  test("a route Core does not serve reads as not available yet", async () => {
    const error = await failureOf(() =>
      json(404, { detail: "The requested route does not exist." }),
    );
    assert.equal(error.status, 501);
    assert.match(error.message, /not available yet/);
    assert.match(error.message, /HTTP 404/);
  });

  test("a record that is not found stays a plain 404", async () => {
    const error = await failureOf(() => json(404, { detail: "The unit was not found." }));
    assert.equal(error.status, 404);
    assert.match(error.message, /^The unit was not found\. \(HTTP 404\)/);
  });

  test("an expired session asks to sign in again", async () => {
    const error = await failureOf(() => json(401, { detail: "Not authenticated." }));
    assert.equal(error.status, 401);
    assert.match(error.message, /Sign in again/);
  });

  test("a wrong password is an answer, not a fault", async () => {
    const error = await failureOf(
      () => json(401, { detail: "Invalid credentials." }),
      "/auth/login",
    );
    assert.equal(error.message.includes("HTTP"), false);
  });
});

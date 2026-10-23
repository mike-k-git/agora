import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { safeLoginRedirect } from "@/lib/auth/redirect";

const ORIGIN = "https://agora.example";

describe("safeLoginRedirect", () => {
  test("falls back for missing and malformed destinations", () => {
    for (const next of [null, ""]) {
      assert.equal(safeLoginRedirect(next, ORIGIN), "/dashboard");
    }
    assert.equal(safeLoginRedirect("/safe", "not a valid origin"), "/dashboard");
  });

  test("rejects protocol-relative and backslash-based external destinations", () => {
    for (const next of [
      "//evil.invalid/phish",
      "/\\evil.invalid/phish",
      "\\\\evil.invalid\\phish",
      "/.//evil.invalid/phish",
      "/safe/..//evil.invalid/phish",
      "https://agora.example//evil.invalid/phish",
    ]) {
      assert.equal(safeLoginRedirect(next, ORIGIN), "/dashboard");
    }
  });

  test("rejects external schemes, hosts, ports and subdomains", () => {
    for (const next of [
      "https://evil.invalid/phish",
      "http://agora.example/phish",
      "https://agora.example.evil.invalid/phish",
      "https://evil.invalid@agora.example/phish",
      "https://agora.example@evil.invalid/phish",
      "https://agora.example:8443/phish",
      "https://user:password@agora.example/phish",
      "javascript:alert(1)",
      "data:text/html,<h1>phish</h1>",
    ]) {
      assert.equal(safeLoginRedirect(next, ORIGIN), "/dashboard");
    }
  });

  test("preserves safe same-origin paths, queries and hashes", () => {
    assert.equal(safeLoginRedirect("/motions", ORIGIN), "/motions");
    assert.equal(
      safeLoginRedirect("/join?invite=token%2Fwith%2Fslash", ORIGIN),
      "/join?invite=token%2Fwith%2Fslash",
    );
    assert.equal(
      safeLoginRedirect("https://agora.example/join?invite=token#claim", ORIGIN),
      "/join?invite=token#claim",
    );
    assert.equal(safeLoginRedirect("#section", ORIGIN), "/#section");
  });

  test("preserves the invite target after browser query decoding", () => {
    const loginUrl = new URL(
      "https://agora.example/login?next=%2Fjoin%3Finvite%3Done-time-token",
    );
    assert.equal(
      safeLoginRedirect(loginUrl.searchParams.get("next"), ORIGIN),
      "/join?invite=one-time-token",
    );
  });
});

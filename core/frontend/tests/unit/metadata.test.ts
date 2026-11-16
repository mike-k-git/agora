import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import { openGraph, siteOrigin } from "@/lib/metadata";

type TestGlobals = { testHeaders?: Record<string, string>; testCookies?: Map<string, string> };
const globals = globalThis as TestGlobals;

afterEach(() => {
  delete globals.testHeaders;
  delete globals.testCookies;
});

describe("the site's own address", () => {
  test("is the one the browser used, as nginx forwards it", async () => {
    globals.testHeaders = { host: "core-frontend:3000", "x-forwarded-host": "localhost:8443", "x-forwarded-proto": "https" };
    assert.equal(await siteOrigin(), "https://localhost:8443");
  });

  test("takes the first entry of a forwarded list", async () => {
    globals.testHeaders = { "x-forwarded-host": "agora.example, proxy.internal", "x-forwarded-proto": "https, http" };
    assert.equal(await siteOrigin(), "https://agora.example");
  });

  test("falls back to Host, then to the development address", async () => {
    globals.testHeaders = { host: "localhost:3988" };
    assert.equal(await siteOrigin(), "http://localhost:3988");
    globals.testHeaders = {};
    assert.equal(await siteOrigin(), "http://localhost:3000");
  });
});

describe("Open Graph data", () => {
  test("names the site and describes it, with no address by default", async () => {
    const og = await openGraph();
    assert.equal(og.type, "website");
    assert.equal(og.siteName, "Agora");
    assert.equal(og.title, "Agora");
    assert.equal(og.locale, "en_GB");
    assert.equal(og.url, undefined);
    assert.ok(og.description.length > 0);
  });

  test("carries a page's own title and path", async () => {
    const og = await openGraph({ path: "/privacy", title: "Privacy Policy" });
    assert.equal(og.title, "Privacy Policy");
    assert.equal(og.url, "/privacy");
  });

  test("follows the language of the request", async () => {
    globals.testCookies = new Map([["locale", "de"]]);
    const og = await openGraph();
    assert.equal(og.locale, "de_DE");
    assert.match(og.description, /Abstimmung/);
  });
});

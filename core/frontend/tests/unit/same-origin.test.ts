import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { isCrossSiteWrite, isSameOriginWrite } from "@/lib/api/same-origin";

/** A request as the app receives it: `url` is the address the server itself sees. */
const request = (url: string, entries: Record<string, string>, method = "POST") =>
  new Request(url, { method, headers: entries });

const DIRECT = "http://localhost:3000/api/motions";
const BEHIND_NGINX = "http://core-frontend:3000/api/motions";

describe("the origin of a write", () => {
  test("is accepted from this app's own address", () => {
    // `npm run dev`, no nginx: the browser talks to Next directly.
    assert.ok(isSameOriginWrite(request(DIRECT, { origin: "http://localhost:3000", host: "localhost:3000" })));
    // Through nginx, which names the address and the scheme the browser used.
    const nginx = { host: "core-frontend:3000", "x-forwarded-host": "localhost:8443", "x-forwarded-proto": "https" };
    assert.ok(isSameOriginWrite(request(BEHIND_NGINX, { ...nginx, origin: "https://localhost:8443" })));
    // A default port is the same origin whether it is written or not.
    const deployed = { host: "core-frontend:3000", "x-forwarded-host": "agora.example", "x-forwarded-proto": "https" };
    assert.ok(isSameOriginWrite(request(BEHIND_NGINX, { ...deployed, origin: "https://agora.example" })));
    assert.ok(isSameOriginWrite(request(BEHIND_NGINX, { ...deployed, origin: "https://agora.example:443" })));
  });

  test("is refused from the same host on another scheme", () => {
    const https = { host: "agora.example", "x-forwarded-proto": "https" };
    assert.equal(isSameOriginWrite(request("http://agora.example/api/x", { ...https, origin: "http://agora.example" })), false);
    assert.equal(
      isSameOriginWrite(request(DIRECT, { origin: "https://localhost:3000", host: "localhost:3000" })),
      false,
    );
  });

  test("is refused from anywhere else, and when it is missing", () => {
    const nginx = { host: "core-frontend:3000", "x-forwarded-host": "localhost:8443", "x-forwarded-proto": "https" };
    const refused: Record<string, string>[] = [
      { origin: "https://evil.example", host: "localhost:8443" },
      { ...nginx, origin: "https://evil.example" },
      { ...nginx, origin: "https://localhost:9443" },
      { ...nginx, origin: "https://localhost:8443.evil.example" },
      { ...nginx, origin: "null" },
      { ...nginx },
      { origin: "https://localhost:8443" },
    ];
    for (const entries of refused) {
      assert.equal(isSameOriginWrite(request(BEHIND_NGINX, entries)), false, JSON.stringify(entries));
    }
  });
});

describe("a write to the BFF from another site", () => {
  const ours = { origin: "http://localhost:3000", host: "localhost:3000" };
  const theirs = { origin: "https://evil.example", host: "localhost:3000" };
  const none = { host: "localhost:3000" };

  test("is every write whose origin is not ours, or is missing", () => {
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      assert.equal(isCrossSiteWrite(request(DIRECT, theirs, method)), true, method);
      assert.equal(isCrossSiteWrite(request(DIRECT, none, method)), true, method);
      assert.equal(isCrossSiteWrite(request(DIRECT, ours, method)), false, method);
    }
  });

  test("is never a read, which a browser may send without an origin", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(isCrossSiteWrite(request(DIRECT, theirs, method)), false, method);
      assert.equal(isCrossSiteWrite(request(DIRECT, none, method)), false, method);
    }
  });
});

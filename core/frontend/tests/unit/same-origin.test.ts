import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { isCrossSiteWrite, isSameOriginWrite } from "@/lib/api/same-origin";

describe("the origin of a write", () => {
  const headers = (entries: Record<string, string>) => new Headers(entries);

  test("is accepted from this app's own address", () => {
    assert.ok(isSameOriginWrite(headers({ origin: "http://localhost:3000", host: "localhost:3000" })));
    assert.ok(
      isSameOriginWrite(
        headers({
          origin: "https://localhost:8443",
          host: "core-frontend:3000",
          "x-forwarded-host": "localhost:8443",
        }),
      ),
    );
  });

  test("is refused from anywhere else, and when it is missing", () => {
    const refused: Record<string, string>[] = [
      { origin: "https://evil.example", host: "localhost:8443" },
      { origin: "https://evil.example", host: "localhost:8443", "x-forwarded-host": "localhost:8443" },
      { origin: "https://localhost:8443.evil.example", host: "localhost:8443" },
      { origin: "null", host: "localhost:8443" },
      { host: "localhost:8443" },
      { origin: "https://localhost:8443" },
    ];
    for (const entries of refused) {
      assert.equal(isSameOriginWrite(headers(entries)), false, JSON.stringify(entries));
    }
  });
});

describe("a write to the BFF from another site", () => {
  const ours = new Headers({ origin: "https://localhost:8443", host: "localhost:8443" });
  const theirs = new Headers({ origin: "https://evil.example", host: "localhost:8443" });
  const none = new Headers({ host: "localhost:8443" });

  test("is every write whose origin is not ours, or is missing", () => {
    for (const method of ["POST", "PATCH", "PUT", "DELETE", "post"]) {
      assert.equal(isCrossSiteWrite(method, theirs), true, method);
      assert.equal(isCrossSiteWrite(method, none), true, method);
      assert.equal(isCrossSiteWrite(method, ours), false, method);
    }
  });

  test("is never a read, which a browser may send without an origin", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(isCrossSiteWrite(method, theirs), false, method);
      assert.equal(isCrossSiteWrite(method, none), false, method);
    }
  });
});

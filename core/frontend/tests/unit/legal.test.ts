import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { en } from "@/lib/i18n/en";
import { register } from "@/lib/auth/actions";
import { registerSchema } from "@/lib/auth/schemas";
import { readLegalDocument } from "@/lib/legal";

const ticked = {
  email: "resident@example.com",
  password: "a long enough passphrase 1",
  passwordConfirmation: "a long enough passphrase 1",
  acceptLegal: true,
};

describe("legal documents", () => {
  test("reads each document with its title and version line", async () => {
    const privacy = await readLegalDocument("privacy-policy");
    assert.match(privacy, /^# Privacy Policy$/m);
    assert.match(privacy, /^Version: \d{4}-\d{2}-\d{2}$/m);

    const terms = await readLegalDocument("terms-of-service");
    assert.match(terms, /^# Terms of Service$/m);
    assert.match(terms, /^Version: \d{4}-\d{2}-\d{2}$/m);
  });
});

describe("what the Privacy Policy says", () => {
  test("the delete button is active, and /verify's outside server is named", async () => {
    const privacy = await readLegalDocument("privacy-policy");
    assert.match(privacy, /delete your account at any time from your settings/);
    assert.doesNotMatch(privacy, /button in your settings is \(not active yet\)/);
    assert.match(privacy, /public Avalanche server/);
  });
});

describe("sign-up acceptance", () => {
  test("accepts a ticked box", () => {
    assert.equal(registerSchema(en).safeParse(ticked).success, true);
  });

  test("refuses an unticked, missing or non-boolean box, under the box", () => {
    const { acceptLegal: _, ...withoutBox } = ticked;
    for (const input of [{ ...ticked, acceptLegal: false }, withoutBox, { ...ticked, acceptLegal: "true" }]) {
      const result = registerSchema(en).safeParse(input);
      assert.equal(result.success, false);
      assert.deepEqual(
        result.error?.issues.map((issue) => issue.path),
        [["acceptLegal"]],
      );
    }
  });

  test("the server action refuses an unticked box without calling Core", async () => {
    const previousFetch = globalThis.fetch;
    const previousUrl = process.env.AGORA_API_URL;
    // Without a backend address the action stops before fetch whatever the box
    // says, so "no call" would prove nothing.
    process.env.AGORA_API_URL = "http://core.test";
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response("{}", { status: 503 });
    };

    try {
      const result = await register({ ...ticked, acceptLegal: false });
      assert.deepEqual(result, { ok: false, message: "Check the form and try again." });
      assert.equal(calls, 0);

      // The same request with the box ticked does reach Core.
      await register(ticked);
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousUrl === undefined) delete process.env.AGORA_API_URL;
      else process.env.AGORA_API_URL = previousUrl;
    }
  });
});

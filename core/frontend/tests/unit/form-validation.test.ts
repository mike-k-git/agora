import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { emailSchema, loginSchema, registerSchema } from "@/lib/auth/schemas";
import { createUnitSchema, inviteResidentSchema } from "@/lib/schemas/resident";

const long = (length: number) => `${"a".repeat(length - "@example.test".length)}@example.test`;

describe("an email address, as Core reads it", () => {
  test("a space from a paste is not an error, and the trimmed address goes on", () => {
    assert.equal(emailSchema.parse("  owner@example.test \n"), "owner@example.test");
  });

  test("255 characters pass and 256 do not, so Core is never asked to refuse it", () => {
    assert.ok(emailSchema.safeParse(long(255)).success);
    const tooLong = emailSchema.safeParse(long(256));
    assert.equal(tooLong.success, false);
    assert.match(tooLong.error?.issues[0].message ?? "", /at most 255/);
  });

  test("what is not an address is refused, with the same words", () => {
    for (const value of ["", "   ", "owner", "owner@", "a b@example.test"]) {
      const result = emailSchema.safeParse(value);
      assert.equal(result.success, false, JSON.stringify(value));
      assert.match(result.error?.issues[0].message ?? "", /valid email/);
    }
  });

  test("every form that takes one reads it the same way", () => {
    const pasted = " owner@example.test ";
    const password = "at-least-8";
    assert.equal(loginSchema.parse({ email: pasted, password }).email, "owner@example.test");
    assert.equal(
      registerSchema.parse({
        email: pasted,
        password,
        passwordConfirmation: password,
        acceptLegal: true,
      }).email,
      "owner@example.test",
    );
    assert.equal(inviteResidentSchema.parse({ email: pasted }).email, "owner@example.test");
    assert.equal(inviteResidentSchema.safeParse({ email: long(256) }).success, false);
  });
});

test("a unit's number and name stop at Core's 255 characters", () => {
  const unit = (number: string, name?: string) => ({ orgId: "org", number, name });
  assert.ok(createUnitSchema.safeParse(unit("1".repeat(255), "n".repeat(255))).success);
  assert.equal(createUnitSchema.safeParse(unit("1".repeat(256))).success, false);
  assert.equal(createUnitSchema.safeParse(unit("1", "n".repeat(256))).success, false);
  assert.equal(createUnitSchema.safeParse(unit("   ")).success, false);
});

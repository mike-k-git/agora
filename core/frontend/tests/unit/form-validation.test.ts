import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { en } from "@/lib/i18n/en";
import { emailSchema, loginSchema, registerSchema } from "@/lib/auth/schemas";
import {
  createUnitSchema,
  inviteResidentSchema,
  updateBuildingSchema,
} from "@/lib/schemas/resident";

const long = (length: number) => `${"a".repeat(length - "@example.test".length)}@example.test`;

describe("an email address, as Core reads it", () => {
  test("a space from a paste is not an error, and the trimmed address goes on", () => {
    assert.equal(emailSchema(en).parse("  owner@example.test \n"), "owner@example.test");
  });

  test("255 characters pass and 256 do not, so Core is never asked to refuse it", () => {
    assert.ok(emailSchema(en).safeParse(long(255)).success);
    const tooLong = emailSchema(en).safeParse(long(256));
    assert.equal(tooLong.success, false);
    assert.match(tooLong.error?.issues[0].message ?? "", /at most 255/);
  });

  test("what is not an address is refused, with the same words", () => {
    for (const value of ["", "   ", "owner", "owner@", "a b@example.test"]) {
      const result = emailSchema(en).safeParse(value);
      assert.equal(result.success, false, JSON.stringify(value));
      assert.match(result.error?.issues[0].message ?? "", /valid email/);
    }
  });

  test("every form that takes one reads it the same way", () => {
    const pasted = " owner@example.test ";
    const password = "at-least-8";
    assert.equal(loginSchema(en).parse({ email: pasted, password }).email, "owner@example.test");
    assert.equal(
      registerSchema(en).parse({
        email: pasted,
        password,
        passwordConfirmation: password,
        acceptLegal: true,
      }).email,
      "owner@example.test",
    );
    assert.equal(inviteResidentSchema(en).parse({ email: pasted }).email, "owner@example.test");
    assert.equal(inviteResidentSchema(en).safeParse({ email: long(256) }).success, false);
  });
});

test("a unit's number and name stop at Core's 255 characters", () => {
  const unit = (number: string, name?: string) => ({ orgId: "org", number, name });
  assert.ok(createUnitSchema(en).safeParse(unit("1".repeat(255), "n".repeat(255))).success);
  assert.equal(createUnitSchema(en).safeParse(unit("1".repeat(256))).success, false);
  assert.equal(createUnitSchema(en).safeParse(unit("1", "n".repeat(256))).success, false);
  assert.equal(createUnitSchema(en).safeParse(unit("   ")).success, false);
});

test("a building's name and address explain themselves in the language given", () => {
  const issue = (values: object) =>
    updateBuildingSchema(en).safeParse({ orgId: "o", ...values }).error?.issues[0].message;
  assert.equal(issue({ name: "   " }), en.auth.requestOrgNameRequired);
  assert.equal(issue({ name: "n".repeat(256) }), en.auth.requestOrgNameTooLong);
  assert.equal(issue({ address: "a".repeat(256) }), en.auth.requestOrgAddressTooLong);
  assert.ok(updateBuildingSchema(en).safeParse({ orgId: "o", name: "n".repeat(255) }).success);
});

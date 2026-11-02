import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { can, denialMessage, roleOf } from "@/lib/auth/permissions";
import type { OrgMembership } from "@/lib/api/types";

function membership(over: Partial<OrgMembership> = {}): OrgMembership {
  return {
    orgId: "org-1",
    orgName: "Building",
    orgAddress: null,
    isAdmin: false,
    units: [],
    ...over,
  };
}

describe("roleOf", () => {
  test("the admin panel grants admin only where the account administers", () => {
    assert.equal(roleOf("admin", membership({ isAdmin: true })), "admin");
    assert.equal(roleOf("admin", membership({ isAdmin: false })), "resident");
  });

  test("the resident panel is never admin, even in a building one administers", () => {
    // Running a vote and voting in it are separable in the record, and this is
    // where that separation is enforced.
    assert.equal(roleOf("resident", membership({ isAdmin: true })), "resident");
  });
});

describe("can", () => {
  test("an administrator runs the building but does not vote in it", () => {
    assert.equal(can("admin", "unit:create"), true);
    assert.equal(can("admin", "resident:assign"), true);
    assert.equal(can("admin", "building:edit"), true);
    assert.equal(can("admin", "motion:vote"), false);
  });

  test("a resident votes but administers nothing", () => {
    assert.equal(can("resident", "motion:vote"), true);
    assert.equal(can("resident", "proposal:create"), true);
    assert.equal(can("resident", "resident:view"), false);
    assert.equal(can("resident", "unit:create"), false);
    assert.equal(can("resident", "building:edit"), false);
  });

  test("every capability has a refusal to show", () => {
    const capabilities = [
      "motion:view", "motion:create", "motion:cancel", "motion:seal", "motion:vote",
      "proposal:view", "proposal:create", "proposal:react", "proposal:archive",
      "bylaw:view", "bylaw:propose",
      "unit:create", "unit:delete", "resident:view", "resident:assign", "resident:remove",
      "admin:overview", "building:edit", "building:delete",
    ] as const;

    for (const capability of capabilities) {
      const message = denialMessage(capability);
      assert.equal(typeof message, "string", `${capability} has no message`);
      assert.ok(message.length > 0, `${capability} has an empty message`);
    }
  });
});

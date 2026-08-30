import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { selectScope } from "@/lib/auth/identity";
import { ALL_BUILDINGS, type OrgMembership } from "@/lib/api/types";

const unit = (id: string, label: string, role: "OWNER" | "TENANT" = "OWNER") => ({
  membershipId: `m-${id}`,
  unitId: id,
  unit: label,
  unitRole: role,
});

function building(over: Partial<OrgMembership> = {}): OrgMembership {
  return { orgId: "a", orgName: "A", orgAddress: null, isAdmin: false, units: [], ...over };
}

describe("selectScope", () => {
  test("an account with nothing gets a session it can still hold", () => {
    // Not an error: this is what every new Core account looks like, and the
    // proxy routes it to the welcome page rather than into the app.
    assert.deepEqual(selectScope([]), {
      panel: "resident",
      activeOrgId: null,
      activeUnitId: null,
    });
  });

  test("residency is the default hat", () => {
    const memberships = [building({ isAdmin: true, units: [unit("u1", "1A")] })];
    assert.equal(selectScope(memberships).panel, "resident");
  });

  test("an administrator who lives nowhere lands in the admin panel", () => {
    assert.equal(selectScope([building({ isAdmin: true })]).panel, "admin");
  });

  test("a panel the account cannot use falls back to one it can", () => {
    const memberships = [building({ isAdmin: true })];
    assert.equal(selectScope(memberships, { panel: "resident" }).panel, "admin");
  });

  test("a building outside the panel falls back to the panel's first", () => {
    const memberships = [
      building({ orgId: "admin-only", isAdmin: true }),
      building({ orgId: "lived-in", units: [unit("u1", "1A")] }),
    ];

    const scope = selectScope(memberships, { panel: "resident", activeOrgId: "admin-only" });
    assert.equal(scope.activeOrgId, "lived-in");
  });

  test("the aggregate scope is honoured and has no unit", () => {
    const memberships = [building({ units: [unit("u1", "1A")] })];
    const scope = selectScope(memberships, { activeOrgId: ALL_BUILDINGS });

    assert.equal(scope.activeOrgId, ALL_BUILDINGS);
    assert.equal(scope.activeUnitId, null, "no single unit to stand in");
  });

  test("the unit defaults to the building's first and honours a held one", () => {
    const memberships = [
      building({ units: [unit("u1", "1A"), unit("u2", "1B", "TENANT")] }),
    ];

    assert.equal(selectScope(memberships).activeUnitId, "u1");
    assert.equal(selectScope(memberships, { activeUnitId: "u2" }).activeUnitId, "u2");
  });

  test("a unit that is not held is dropped rather than carried", () => {
    const memberships = [building({ units: [unit("u1", "1A")] })];
    assert.equal(selectScope(memberships, { activeUnitId: "u-elsewhere" }).activeUnitId, "u1");
  });

  test("changing building re-picks the unit", () => {
    const memberships = [
      building({ orgId: "a", units: [unit("u1", "1A")] }),
      building({ orgId: "b", units: [unit("u9", "9Z")] }),
    ];

    const scope = selectScope(memberships, { activeOrgId: "b", activeUnitId: "u1" });
    assert.equal(scope.activeOrgId, "b");
    assert.equal(scope.activeUnitId, "u9", "the other building's unit does not travel");
  });

  test("a building held without a unit has no active unit", () => {
    const memberships = [building({ isAdmin: true })];
    assert.equal(selectScope(memberships, { panel: "admin" }).activeUnitId, null);
  });
});

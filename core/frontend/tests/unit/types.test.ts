import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  ALL_BUILDINGS,
  activeMembership,
  canUsePanel,
  hasBuilding,
  isAuthIdentity,
  panelMemberships,
  type AuthIdentity,
  type OrgMembership,
} from "@/lib/api/types";

const held = {
  membershipId: "m-1",
  unitId: "u-1",
  unit: "1A",
  unitRole: "OWNER" as const,
};

function building(over: Partial<OrgMembership> = {}): OrgMembership {
  return { orgId: "a", orgName: "A", orgAddress: null, isAdmin: false, units: [], ...over };
}

function identity(over: Partial<AuthIdentity> = {}): AuthIdentity {
  return {
    userId: "11111111-1111-4111-8111-111111111111",
    name: null,
    email: "someone@agora.test",
    panel: "resident",
    activeOrgId: "a",
    activeUnitId: "u-1",
    memberships: [building({ units: [held] })],
    ...over,
  };
}

describe("panelMemberships", () => {
  test("the two panels see overlapping sets, not nested ones", () => {
    const memberships = [
      building({ orgId: "runs", isAdmin: true }),
      building({ orgId: "lives", units: [held] }),
      building({ orgId: "both", isAdmin: true, units: [held] }),
    ];

    assert.deepEqual(
      panelMemberships(memberships, "admin").map((m) => m.orgId),
      ["runs", "both"],
    );
    assert.deepEqual(
      panelMemberships(memberships, "resident").map((m) => m.orgId),
      ["lives", "both"],
    );
  });

  test("canUsePanel follows from it", () => {
    assert.equal(canUsePanel([building({ isAdmin: true })], "resident"), false);
    assert.equal(canUsePanel([building({ units: [held] })], "resident"), true);
  });
});

describe("activeMembership", () => {
  test("the aggregate scope resolves to no single building", () => {
    assert.equal(activeMembership(identity({ activeOrgId: ALL_BUILDINGS })), null);
  });

  test("a building that is not among the memberships throws", () => {
    // Silently showing a different building's data would be worse than failing.
    assert.throws(() => activeMembership(identity({ activeOrgId: "ghost" })));
  });
});

describe("isAuthIdentity", () => {
  test("accepts a session with a building", () => {
    assert.equal(isAuthIdentity(identity()), true);
  });

  test("accepts an account that belongs to nothing yet", () => {
    assert.equal(
      isAuthIdentity(
        identity({ memberships: [], activeOrgId: null, activeUnitId: null }),
      ),
      true,
    );
  });

  test("rejects a scopeless session that still claims a building", () => {
    // Forged or stale, not a person waiting to be added to one.
    assert.equal(
      isAuthIdentity(identity({ memberships: [], activeUnitId: null })),
      false,
    );
  });

  test("rejects a panel the account cannot act in", () => {
    assert.equal(
      isAuthIdentity(identity({ panel: "admin" })),
      false,
      "no building is administered",
    );
  });

  test("rejects a malformed active unit", () => {
    assert.equal(isAuthIdentity({ ...identity(), activeUnitId: 7 }), false);
  });

  test("rejects anything that is not an object", () => {
    for (const value of [null, undefined, 1, "x", []]) {
      assert.equal(isAuthIdentity(value), false, String(value));
    }
  });
});

describe("hasBuilding", () => {
  test("is what decides between the app and the welcome page", () => {
    assert.equal(hasBuilding(identity()), true);
    assert.equal(
      hasBuilding(identity({ memberships: [], activeOrgId: null, activeUnitId: null })),
      false,
    );
  });
});

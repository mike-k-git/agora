import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { ALL_BUILDINGS, type AuthIdentity, type OrgMembership } from "@/lib/api/types";
import { membershipFor, toScopedViewer, toViewer } from "@/lib/auth/viewer";
import { ApiError } from "@/lib/mock/store";

const held = { membershipId: "m-1", unitId: "u-1", unit: "1A", unitRole: "OWNER" as const };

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

describe("toViewer", () => {
  test("flattens the active building so selectors can read it directly", () => {
    const viewer = toViewer(identity());

    assert.equal(viewer.orgId, "a");
    assert.equal(viewer.role, "resident");
    assert.equal(viewer.email, "someone@agora.test");
  });

  test("the role is per building, not per account", () => {
    const runs = identity({
      panel: "admin",
      memberships: [building({ isAdmin: true, units: [held] })],
    });
    assert.equal(toViewer(runs).role, "admin");
  });

  test("refuses the aggregate scope rather than handing over a sentinel", () => {
    // A selector filtering on `viewer.orgId` would otherwise read "ALL" and
    // return nothing, which looks like an empty building.
    assert.throws(() => toViewer(identity({ activeOrgId: ALL_BUILDINGS })));
  });
});

describe("toScopedViewer", () => {
  test("one building in scope when one is selected", () => {
    assert.deepEqual(
      toScopedViewer(identity()).memberships.map((m) => m.orgId),
      ["a"],
    );
  });

  test("every building of the panel in the aggregate scope", () => {
    const many = identity({
      activeOrgId: ALL_BUILDINGS,
      memberships: [
        building({ orgId: "lives", units: [held] }),
        building({ orgId: "runs", isAdmin: true }),
      ],
    });

    assert.deepEqual(
      toScopedViewer(many).memberships.map((m) => m.orgId),
      ["lives"],
      "the resident panel sees only where it means something",
    );
  });
});

describe("membershipFor", () => {
  test("hands back the viewer's own membership of a building they may act in", () => {
    const admin = identity({
      panel: "admin",
      memberships: [building({ orgId: "runs", isAdmin: true })],
      activeOrgId: "runs",
      activeUnitId: null,
    });

    const membership = membershipFor(toScopedViewer(admin), "runs", "unit:create");
    assert.equal(membership.orgId, "runs");
  });

  test("a building not held is absence, not refusal", () => {
    // Saying "you may not touch that one" confirms it exists.
    assert.throws(
      () => membershipFor(toScopedViewer(identity()), "elsewhere", "unit:create"),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  });

  test("a building held without the right is a refusal", () => {
    assert.throws(
      () => membershipFor(toScopedViewer(identity()), "a", "unit:create"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });
});

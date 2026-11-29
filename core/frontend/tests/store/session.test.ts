import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { ALL_BUILDINGS, type AuthIdentity } from "@/lib/api/types";
import { toScopedViewer } from "@/lib/auth/viewer";
import {
  ApiError,
  addResident,
  authenticate,
  claimInvite,
  createUnit,
  refreshAccess,
  switchOrganization,
  switchPanel,
  switchUnit,
} from "@/lib/mock/store";

/** What a session is allowed to become, and what it must refuse to become. */

function signIn(email: string): AuthIdentity {
  const identity = authenticate(email, "demo1234");
  assert.ok(identity, `${email} signs in`);
  return identity;
}

/**
 * A seeded account that belongs to no unit in this building.
 *
 * Found rather than named: the fixture's cast moves, and a test that hard-codes
 * "elena is a stranger here" starts asserting the wrong thing the moment she is
 * seeded into the building.
 */
function accountOutside(orgId: string): AuthIdentity {
  const candidates = [
    "marc@agora.test", "elena@agora.test", "pau@agora.test", "nadia@agora.test",
    "irene@agora.test", "joan@agora.test", "tomas@agora.test", "nuria@agora.test",
    "oriol@agora.test", "lena@agora.test", "ivan@agora.test", "hana@agora.test",
    "omar@agora.test", "owner@agora.test", "tenant@agora.test",
  ];

  for (const email of candidates) {
    const identity = authenticate(email, "demo1234");
    if (identity && !identity.memberships.some((m) => m.orgId === orgId)) return identity;
  }

  throw new Error("the fixture has no account outside this building");
}

describe("signing in", () => {
  test("a wrong password is refused without saying which half was wrong", () => {
    assert.equal(authenticate("admin@agora.test", "nope"), null);
    assert.equal(authenticate("nobody@agora.test", "demo1234"), null);
  });

  test("lands in the resident panel when the account lives somewhere", () => {
    const marc = signIn("marc@agora.test");
    assert.equal(marc.panel, "resident");
    assert.ok(marc.activeOrgId);
    assert.ok(marc.activeUnitId, "and standing in one of its units");
  });

  test("several units in one building are all carried, not collapsed", () => {
    // The data loss the backend was reworked to prevent.
    const marc = signIn("marc@agora.test");
    const inActive = marc.memberships.find((m) => m.orgId === marc.activeOrgId);
    assert.ok(inActive);
    assert.ok(inActive.units.length >= 2, "Marc holds more than one unit here");
  });
});

describe("switching", () => {
  test("a panel the account cannot act in is refused", () => {
    const tenant = signIn("tenant@agora.test");
    assert.throws(
      () => switchPanel(tenant, "admin"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });

  test("a building outside the current panel is refused, not silently swapped", () => {
    const admin = switchPanel(signIn("admin@agora.test"), "admin");
    assert.throws(
      () => switchOrganization(admin, "org-does-not-exist"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });

  test("the aggregate scope is selectable and drops the active unit", () => {
    const marc = signIn("marc@agora.test");
    const everywhere = switchOrganization(marc, ALL_BUILDINGS);
    assert.equal(everywhere.activeOrgId, ALL_BUILDINGS);
    assert.equal(everywhere.activeUnitId, null);
  });

  test("a unit is switched to only where it is held", () => {
    const marc = signIn("marc@agora.test");
    const active = marc.memberships.find((m) => m.orgId === marc.activeOrgId);
    assert.ok(active);

    const other = active.units.find((u) => u.unitId !== marc.activeUnitId);
    assert.ok(other?.unitId, "Marc holds a second unit to switch to");

    const moved = switchUnit(marc, other.unitId);
    assert.equal(moved.activeUnitId, other.unitId);

    assert.throws(
      () => switchUnit(marc, "u-not-held"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });

  test("switching building re-picks the unit rather than carrying one across", () => {
    const marc = signIn("marc@agora.test");
    const elsewhere = marc.memberships.find((m) => m.orgId !== marc.activeOrgId);
    if (!elsewhere) return; // the fixture has Marc in one building only

    const moved = switchOrganization(marc, elsewhere.orgId);
    const held = elsewhere.units.map((u) => u.unitId);
    assert.ok(moved.activeUnitId === null || held.includes(moved.activeUnitId));
  });
});

describe("refreshing access", () => {
  test("picks up a unit granted while the session was open", () => {
    const admin = switchPanel(signIn("admin@agora.test"), "admin");
    const resident = signIn("tenant@agora.test");

    const before = resident.memberships.flatMap((m) => m.units).length;

    const unit = createUnit(toScopedViewer(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-401",
    });
    addResident(toScopedViewer(admin), unit.id, {
      email: "tenant@agora.test",
      role: "owner",
    });

    // The session in hand still says what it said. This is the whole problem.
    assert.equal(resident.memberships.flatMap((m) => m.units).length, before);

    const refreshed = refreshAccess(resident);
    assert.equal(refreshed.memberships.flatMap((m) => m.units).length, before + 1);
  });

  test("keeps the panel and the place it was standing in", () => {
    const marc = signIn("marc@agora.test");
    const refreshed = refreshAccess(marc);

    assert.equal(refreshed.panel, marc.panel);
    assert.equal(refreshed.activeOrgId, marc.activeOrgId);
    assert.equal(refreshed.activeUnitId, marc.activeUnitId);
  });
});

describe("claiming an invitation", () => {
  test("the claim grants the unit it was written for", () => {
    const admin = switchPanel(signIn("admin@agora.test"), "admin");
    const unit = createUnit(toScopedViewer(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-501",
    });

    // Somebody with an account who is a stranger to *this* building, so the
    // administrator's click writes an invitation rather than seating them.
    const outsider = accountOutside(admin.activeOrgId as string);
    const created = addResident(toScopedViewer(admin), unit.id, {
      email: outsider.email,
      role: "tenant",
    });
    assert.equal(created.outcome, "invited");
    if (created.outcome !== "invited") return;

    const before = outsider.memberships.flatMap((m) => m.units).length;
    const after = claimInvite(outsider, created.claimToken);

    assert.equal(after.memberships.flatMap((m) => m.units).length, before + 1);
  });

  test("another account cannot use the invitation, and it stays for the invited one", () => {
    const admin = switchPanel(signIn("admin@agora.test"), "admin");
    const unit = createUnit(toScopedViewer(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-502",
    });
    const outsider = accountOutside(admin.activeOrgId as string);
    const created = addResident(toScopedViewer(admin), unit.id, {
      email: outsider.email,
      role: "tenant",
    });
    assert.equal(created.outcome, "invited");
    if (created.outcome !== "invited") return;

    // As in Core (#424): the same 409 as a spent invitation, nothing written.
    assert.throws(
      () => claimInvite(signIn("marc@agora.test"), created.claimToken),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.message === "The invite is no longer claimable.",
    );

    const before = outsider.memberships.flatMap((m) => m.units).length;
    const after = claimInvite(outsider, created.claimToken);
    assert.equal(after.memberships.flatMap((m) => m.units).length, before + 1);
  });

  test("a token that means nothing is refused", () => {
    assert.throws(
      () => claimInvite(signIn("marc@agora.test"), "not-a-real-token"),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
  });
});

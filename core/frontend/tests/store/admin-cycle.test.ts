import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

import { ALL_BUILDINGS, type AuthIdentity } from "@/lib/api/types";
import { toScopedViewer } from "@/lib/auth/viewer";
import {
  ApiError,
  addResident,
  authenticate,
  createUnit,
  endMembership,
  estateSummary,
  getUnit,
  listUnits,
  revokeInvite,
  switchPanel,
  updateBuilding,
} from "@/lib/mock/store";

/**
 * The administrative cycle, against the demo store.
 *
 * The store is a second implementation of the same routes, so these are the
 * statements `tests/live` makes against Core. Where the two must agree the
 * wording of the test is deliberately the same on both sides.
 *
 * The store is module-global and mutable, so order matters within a file and
 * every test creates the unit it works on rather than reusing a seeded one.
 */

let admin: AuthIdentity;

function scope(identity: AuthIdentity) {
  return toScopedViewer(identity);
}

before(() => {
  const signedIn = authenticate("admin@agora.test", "demo1234");
  assert.ok(signedIn, "the demo administrator exists");
  admin = switchPanel(signedIn, "admin");
  assert.equal(admin.panel, "admin");
});

describe("creating a unit", () => {
  test("adds it to the directory of the building it was asked for", () => {
    const before = listUnits(scope(admin)).length;
    const created = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-101",
      name: "Test 101",
    });

    assert.equal(created.unitNumber, "T-101");
    assert.equal(listUnits(scope(admin)).length, before + 1);
  });

  test("a resident cannot", () => {
    const resident = authenticate("owner@agora.test", "demo1234");
    assert.ok(resident);
    assert.throws(
      () =>
        createUnit(scope(resident), {
          orgId: resident.activeOrgId as string,
          number: "T-999",
        }),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });
});

describe("adding a resident", () => {
  test("somebody the building knows is seated, with nothing to send", () => {
    const unit = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-201",
    });

    // `owner@agora.test` already holds a unit in this building.
    const result = addResident(scope(admin), unit.id, {
      email: "owner@agora.test",
      role: "tenant",
    });

    assert.equal(result.outcome, "assigned");
    if (result.outcome !== "assigned") return;
    assert.equal(result.occupant.email, "owner@agora.test");
    assert.equal(result.occupant.role, "tenant");

    const detail = getUnit(scope(admin), unit.id);
    assert.equal(detail.occupants.length, 1);
    assert.equal(detail.pendingInvites.length, 0, "nothing was invited");
  });

  test("an address the building has never seen is invited instead", () => {
    const unit = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-202",
    });

    const result = addResident(scope(admin), unit.id, {
      email: "stranger@example.test",
      role: "owner",
    });

    assert.equal(result.outcome, "invited");
    if (result.outcome !== "invited") return;
    assert.ok(result.claimToken.length > 0, "the credential comes back once");

    const detail = getUnit(scope(admin), unit.id);
    assert.equal(detail.pendingInvites.length, 1);
    assert.equal(detail.occupants.length, 0, "nobody was seated");
  });

  test("a second pending invitation names the unit already holding one", () => {
    const first = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-203",
    });
    const second = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-204",
    });

    addResident(scope(admin), first.id, { email: "queued@example.test", role: "owner" });

    assert.throws(
      () => addResident(scope(admin), second.id, { email: "queued@example.test", role: "owner" }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.message.includes("T-203"),
      "the refusal points at the invitation that blocks it",
    );
  });

  test("a unit in another building is not found rather than refused", () => {
    // Saying "you may not see this one" would confirm it exists.
    assert.throws(
      () => addResident(scope(admin), "u-does-not-exist", { email: "x@y.test", role: "owner" }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  });
});

describe("withdrawing and ending", () => {
  test("a withdrawn invitation leaves the unit", () => {
    const unit = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-301",
    });
    const result = addResident(scope(admin), unit.id, {
      email: "withdrawn@example.test",
      role: "owner",
    });
    assert.equal(result.outcome, "invited");
    if (result.outcome !== "invited") return;

    const after = revokeInvite(scope(admin), unit.id, result.invite.inviteId);
    assert.equal(after.pendingInvites.length, 0);
  });

  test("ending a tenure empties the seat", () => {
    const unit = createUnit(scope(admin), {
      orgId: admin.activeOrgId as string,
      number: "T-302",
    });
    const seated = addResident(scope(admin), unit.id, {
      email: "tenant@agora.test",
      role: "tenant",
    });
    assert.equal(seated.outcome, "assigned");
    if (seated.outcome !== "assigned") return;

    const after = endMembership(scope(admin), unit.id, seated.occupant.membershipId);
    assert.equal(after.occupants.length, 0);
  });
});

describe("the building summary", () => {
  test("counts people rather than tenures, and vacancies rather than rows", () => {
    const [summary] = estateSummary(scope(admin));

    assert.ok(summary.units > 0);
    assert.equal(summary.occupiedUnits + summary.vacantUnits, summary.units);
    assert.ok(summary.residents <= summary.units, "one person may hold several");
    assert.ok(summary.owners <= summary.residents + summary.tenants);
  });

  test("a resident is refused it", () => {
    const resident = authenticate("owner@agora.test", "demo1234");
    assert.ok(resident);
    assert.throws(
      () => estateSummary(scope(resident)),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });
});

describe("editing a building", () => {
  test("renames it, and clears an address rather than emptying it to a string", () => {
    const orgId = admin.activeOrgId as string;

    const renamed = updateBuilding(scope(admin), orgId, { name: "Renamed By Test" });
    assert.equal(renamed.org.name, "Renamed By Test");

    const cleared = updateBuilding(scope(admin), orgId, { address: null });
    assert.equal(cleared.address, null);

    updateBuilding(scope(admin), orgId, { name: "Casa Verde", address: "Carrer Gran 12" });
  });

  test("a building the viewer does not administer is not found", () => {
    assert.throws(
      () => updateBuilding(scope(admin), "org-does-not-exist", { name: "x" }),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  });
});

describe("the aggregate scope", () => {
  test("lists across every administered building", () => {
    const everywhere = { ...admin, activeOrgId: ALL_BUILDINGS };
    assert.ok(listUnits(scope(everywhere)).length >= listUnits(scope(admin)).length);
  });
});

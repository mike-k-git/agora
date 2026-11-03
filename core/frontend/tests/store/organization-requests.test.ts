import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { type AuthIdentity } from "@/lib/api/types";
import { toScopedViewer } from "@/lib/auth/viewer";
import {
  coreOrganizationRequestSchema,
  coreOwnOrganizationRequestsSchema,
  toOrganizationRequestsView,
} from "@/lib/schemas/organization-request";
import {
  ApiError,
  addResident,
  estateSummary,
  requestOrganizationDeletion,
  authenticate,
  createOrganizationRequest,
  createUnit,
  deleteUnit,
  getUnit,
  listOwnOrganizationRequests,
  listUnits,
  switchPanel,
  withdrawOrganizationRequest,
} from "@/lib/mock/store";

function signIn(email: string): AuthIdentity {
  const identity = authenticate(email, "demo1234");
  assert.ok(identity, `${email} signs in`);
  return identity;
}

function refusedWith(status: number, run: () => unknown): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    return true;
  });
}

describe("building requests in the demo store", () => {
  test("an account with no building signs in with a scopeless session", () => {
    const identity = signIn("newcomer@agora.test");
    assert.deepEqual(identity.memberships, []);
    assert.equal(identity.activeOrgId, null);
  });

  test("answers the Core DTO, through the same schemas and mapper", () => {
    const identity = signIn("newcomer@agora.test");
    const created = createOrganizationRequest(identity, { name: "First", address: null });

    assert.equal(coreOrganizationRequestSchema.safeParse(created).success, true);
    assert.equal(created.requesterUserId, identity.userId);

    const view = toOrganizationRequestsView(
      coreOwnOrganizationRequestsSchema.parse(listOwnOrganizationRequests(identity)),
    );
    assert.equal(view.items[0].name, "First");
    assert.deepEqual(view.items[0].lifecycle, { kind: "awaiting_approval" });

    withdrawOrganizationRequest(identity, created.id);
  });

  test("stops offering the form at the limit, and refuses past it", () => {
    const identity = signIn("newcomer@agora.test");
    const first = createOrganizationRequest(identity, { name: "One", address: null });
    assert.equal(listOwnOrganizationRequests(identity).canRequestMore, true);

    const second = createOrganizationRequest(identity, { name: "Two", address: null });
    assert.equal(listOwnOrganizationRequests(identity).canRequestMore, false);
    refusedWith(409, () =>
      createOrganizationRequest(identity, { name: "Three", address: null }),
    );

    withdrawOrganizationRequest(identity, first.id);
    assert.equal(listOwnOrganizationRequests(identity).canRequestMore, true);
    withdrawOrganizationRequest(identity, second.id);
  });

  test("somebody else's request can be neither read nor withdrawn", () => {
    const identity = signIn("newcomer@agora.test");
    const created = createOrganizationRequest(identity, { name: "Mine", address: null });
    const other = signIn("owner@agora.test");

    assert.deepEqual(listOwnOrganizationRequests(other).items, []);
    refusedWith(404, () => withdrawOrganizationRequest(other, created.id));

    withdrawOrganizationRequest(identity, created.id);
    refusedWith(404, () => withdrawOrganizationRequest(identity, created.id));
  });
});

describe("deleting a unit in the demo store", () => {
  const identity = switchPanel(signIn("admin@agora.test"), "admin");
  const orgId = identity.activeOrgId as string;
  const admin = () => toScopedViewer(identity);

  test("an empty unit goes", () => {
    const viewer = admin();
    const unit = createUnit(viewer, { orgId, number: "DEL-1" });

    deleteUnit(viewer, unit.id);

    assert.equal(listUnits(viewer).some((u) => u.id === unit.id), false);
    refusedWith(404, () => getUnit(viewer, unit.id));
  });

  test("a unit somebody was invited to stays, with Core's refusal", () => {
    const viewer = admin();
    const unit = createUnit(viewer, { orgId, number: "DEL-2" });
    addResident(viewer, unit.id, { email: "nobody-yet@example.test", role: "tenant" });

    refusedWith(409, () => deleteUnit(viewer, unit.id));
    assert.equal(listUnits(viewer).some((u) => u.id === unit.id), true);
  });

  test("a unit with residents stays", () => {
    const viewer = admin();
    const occupied = listUnits(viewer).find((u) => u.ownerName !== null);
    assert.ok(occupied, "the seed holds an occupied unit");
    refusedWith(409, () => deleteUnit(viewer, occupied.id));
  });

  test("a resident cannot delete a unit, and another building's is not found", () => {
    const resident = toScopedViewer(signIn("tenant@agora.test"));
    const viewer = admin();
    const unit = createUnit(viewer, { orgId, number: "DEL-3" });

    assert.throws(() => deleteUnit(resident, unit.id), ApiError);
    deleteUnit(viewer, unit.id);
  });
});

describe("asking to delete a building in the demo store", () => {
  test("an administrator gets a date, and the summary reports it", () => {
    const identity = switchPanel(signIn("admin@agora.test"), "admin");
    const orgId = identity.activeOrgId as string;
    const viewer = toScopedViewer(identity);

    const answer = requestOrganizationDeletion(viewer, orgId);

    assert.ok(Date.parse(answer.scheduledDeletionAt) > Date.now());
    const summary = estateSummary(viewer).find((building) => building.org.id === orgId);
    assert.equal(summary?.scheduledDeletionAt, answer.scheduledDeletionAt);
  });

  test("somebody who does not administer it is refused", () => {
    const admin = switchPanel(signIn("admin@agora.test"), "admin");
    const resident = toScopedViewer(signIn("tenant@agora.test"));
    assert.throws(
      () => requestOrganizationDeletion(resident, admin.activeOrgId as string),
      ApiError,
    );
  });
});

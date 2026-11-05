import { en } from "@/lib/i18n/en";
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  coreOrganizationRequestSchema,
  coreOwnOrganizationRequestsSchema,
  organizationRequestFormSchema,
  organizationStatusViewSchema,
  toCreateOrganizationRequestBody,
  toOrganizationRequestsView,
  toOrganizationStatusView,
  type CoreOrganizationRequest,
} from "@/lib/schemas/organization-request";

const pending: CoreOrganizationRequest = {
  id: "req-1",
  organizationName: "Harbour Lane 7",
  address: null,
  status: "PENDING",
  rejectionReason: null,
  createdAt: "2026-11-02T10:00:00.000Z",
};

describe("the request form", () => {
  test("trims the name and requires it", () => {
    const parsed = organizationRequestFormSchema(en).parse({ name: "  Harbour  ", address: "" });
    assert.equal(parsed.name, "Harbour");
    assert.equal(
      organizationRequestFormSchema(en).safeParse({ name: "   ", address: "" }).success,
      false,
    );
  });

  test("keeps to Core's limits", () => {
    const long = "x".repeat(256);
    assert.equal(
      organizationRequestFormSchema(en).safeParse({ name: long, address: "" }).success,
      false,
    );
    assert.equal(
      organizationRequestFormSchema(en).safeParse({ name: "A", address: long }).success,
      false,
    );
    assert.equal(
      organizationRequestFormSchema(en).safeParse({ name: "x".repeat(255), address: "" }).success,
      true,
    );
  });

  test("sends no address as null, not as an empty string", () => {
    assert.deepEqual(toCreateOrganizationRequestBody({ name: "A", address: "" }), {
      name: "A",
      address: null,
    });
    assert.deepEqual(toCreateOrganizationRequestBody({ name: "A", address: "B" }), {
      name: "A",
      address: "B",
    });
  });
});

describe("Core request to card", () => {
  test("a pending request waits for approval", () => {
    const view = toOrganizationStatusView(pending);
    assert.deepEqual(view, {
      id: "req-1",
      name: "Harbour Lane 7",
      address: null,
      lifecycle: { kind: "awaiting_approval" },
      submittedAt: "2026-11-02T10:00:00.000Z",
    });
    assert.equal(organizationStatusViewSchema.safeParse(view).success, true);
  });

  test("a rejected request carries its reason", () => {
    const view = toOrganizationStatusView({
      ...pending,
      status: "REJECTED",
      rejectionReason: "Duplicate",
    });
    assert.deepEqual(view?.lifecycle, { kind: "rejected", reason: "Duplicate" });
    assert.equal(organizationStatusViewSchema.safeParse(view).success, true);
  });

  test("an approved request has no card", () => {
    assert.equal(toOrganizationStatusView({ ...pending, status: "APPROVED" }), null);
  });

  test("a deletion deadline is a valid state of the same screen", () => {
    assert.equal(
      organizationStatusViewSchema.safeParse({
        id: "org",
        name: "Building",
        address: null,
        lifecycle: { kind: "scheduled_deletion", effectiveAt: "2026-12-01T00:00:00.000Z" },
        submittedAt: null,
      }).success,
      true,
    );
  });

  test("the reviewer and the requester never reach the screens", () => {
    const parsed = coreOrganizationRequestSchema.parse({
      ...pending,
      requesterUserId: "user",
      reviewedByUserId: "superuser",
    });
    assert.equal("reviewedByUserId" in parsed, false);
    assert.equal("requesterUserId" in parsed, false);
  });
});

describe("the list for the welcome page", () => {
  test("no read route means unknown, not empty, and the form stays", () => {
    assert.deepEqual(toOrganizationRequestsView(null), {
      items: [],
      canRequestMore: true,
      readable: false,
    });
  });

  test("Core decides whether another request is offered", () => {
    const own = coreOwnOrganizationRequestsSchema.parse({
      items: [pending, { ...pending, id: "req-2", status: "APPROVED" }],
      canRequestMore: false,
    });
    const view = toOrganizationRequestsView(own);

    assert.equal(view.readable, true);
    assert.equal(view.canRequestMore, false);
    assert.deepEqual(view.items.map((item) => item.id), ["req-1"]);
  });
});

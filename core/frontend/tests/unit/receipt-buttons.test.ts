import assert from "node:assert/strict";
import test from "node:test";

import type { OrgMembership } from "@/lib/api/types";
import { receiptRows } from "@/lib/receipt/buttons";

const building = (orgId: string, units: OrgMembership["units"]): OrgMembership => ({
  orgId,
  orgName: orgId,
  orgAddress: null,
  isAdmin: false,
  units,
});
const held = (unitId: string | null, unit: string | null) => ({
  membershipId: `m-${unitId}`,
  unitId,
  unit,
  unitRole: "OWNER" as const,
});

const scope = [
  building("a", [held("u1", "1A"), held("u2", null), held("u4", "4D")]),
  building("b", [held("u3", "3C")]),
];

test("Core's order and its units only", () => {
  assert.deepEqual(receiptRows(["u4", "u1"], scope, "a"), [
    { unitId: "u4", label: "4D" },
    { unitId: "u1", label: "1A" },
  ]);
});

test("the ID for a unit the session does not name", () => {
  assert.deepEqual(receiptRows(["u1", "u9"], scope, "a"), [
    { unitId: "u1", label: "1A" },
    { unitId: "u9", label: "u9" },
  ]);
});

test("the ID for a null number", () => {
  assert.deepEqual(receiptRows(["u2"], scope, "a"), [{ unitId: "u2", label: "u2" }]);
});

test("an empty list", () => {
  assert.deepEqual(receiptRows([], scope, "a"), []);
});

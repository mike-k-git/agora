import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { toScopedViewer } from "@/lib/auth/viewer";
import {
  PasswordRefusedError,
  authenticate,
  eraseAccount,
  getUnit,
  listUnits,
  switchPanel,
} from "@/lib/mock/store";

describe("erasing an account in the demo store", () => {
  test("a wrong password changes nothing", () => {
    const identity = authenticate("newcomer@agora.test", "demo1234");
    assert.ok(identity);
    assert.throws(() => eraseAccount(identity, "wrong"), PasswordRefusedError);
    assert.ok(authenticate("newcomer@agora.test", "demo1234"));
  });

  test("the account can no longer sign in, or be erased again", () => {
    const identity = authenticate("newcomer@agora.test", "demo1234");
    assert.ok(identity);
    eraseAccount(identity, "demo1234");
    assert.equal(authenticate("newcomer@agora.test", "demo1234"), null);
    assert.throws(() => eraseAccount(identity, "demo1234"), PasswordRefusedError);
  });

  test("a held unit becomes vacant, and stays in the building", () => {
    const admin = toScopedViewer(switchPanel(authenticate("admin@agora.test", "demo1234")!, "admin"));
    const tenant = authenticate("tenant@agora.test", "demo1234");
    assert.ok(tenant);
    const before = listUnits(admin).find((u) => u.tenantName !== null);
    assert.ok(before);

    const total = listUnits(admin).length;
    const held = tenant.memberships.flatMap((m) => m.units.map((u) => u.unitId));
    eraseAccount(tenant, "demo1234");

    assert.equal(listUnits(admin).length, total);
    for (const unitId of held) {
      if (!unitId) continue;
      const unit = listUnits(admin).find((u) => u.id === unitId);
      if (unit) assert.equal(getUnit(admin, unit.id).occupants.some((o) => o.email === tenant.email), false);
    }
  });
});

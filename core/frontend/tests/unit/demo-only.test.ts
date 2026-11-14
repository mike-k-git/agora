import { test } from "node:test";
import assert from "node:assert/strict";

import { isDemoOnlyPath } from "@/lib/demo-only";
import { routes } from "@/lib/routes";

test("sections with no Core behind them are demo-only, with their sub-pages", () => {
  for (const path of [routes.bylaws, routes.proposals, routes.chat, routes.search]) {
    assert.equal(isDemoOnlyPath(path), true, path);
  }
  assert.equal(isDemoOnlyPath(`${routes.proposals}/p-1`), true);
  assert.equal(isDemoOnlyPath(`${routes.bylaws}/c-1`), true);
});

test("everything Core serves, or is about to, stays reachable", () => {
  for (const path of [
    routes.dashboard,
    routes.motions,
    routes.motionsNew,
    // Core registers the notice routes since #362.
    routes.notifications,
    routes.units,
    routes.settings,
    routes.organizationSettings,
    routes.verify,
    routes.welcome,
  ]) {
    assert.equal(isDemoOnlyPath(path), false, path);
  }
});

test("a path that only starts with the same letters is not caught", () => {
  assert.equal(isDemoOnlyPath(`${routes.chat}-history`), false);
  assert.equal(isDemoOnlyPath(`${routes.search}able`), false);
});

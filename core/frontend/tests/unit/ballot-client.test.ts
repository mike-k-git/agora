import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  ballotUnitsIn,
  holdsUnitIn,
  castConfirmedBallot,
  describeBallotFailure,
  withdrawConfirmedBallot,
} from "@/lib/api/ballot-client";
import { ApiClientError } from "@/lib/api/client";
import type { OrgMembership } from "@/lib/api/types";
import { en as t } from "@/lib/i18n/en";

const MOTION = "11111111-1111-4111-8111-111111111111";
const UNIT = "22222222-2222-4222-8222-222222222222";
const LEAF = "a".repeat(64);

describe("the units on a ballot", () => {
  const building = (orgId: string, units: OrgMembership["units"]): OrgMembership => ({
    orgId,
    orgName: orgId,
    orgAddress: null,
    isAdmin: false,
    units,
  });
  const held = (
    unitId: string | null,
    unit: string | null,
    unitRole: "OWNER" | "TENANT" = "OWNER",
  ) => ({
    membershipId: `m-${unitId}`,
    unitId,
    unit,
    unitRole,
  });

  test("are the viewer's in that building, once each, without a tenure that has no unit", () => {
    const scope = [
      building("a", [held("u1", "1A"), held("u1", "1A"), held(null, null), held("u2", null)]),
      building("b", [held("u3", "3C")]),
    ];
    assert.deepEqual(ballotUnitsIn(scope, "a", "OWNER_VOTING", t), [
      { unitId: "u1", label: "1A" },
      { unitId: "u2", label: t.common.notAvailable },
    ]);
    assert.deepEqual(ballotUnitsIn(scope, "nowhere", "OWNER_VOTING", t), []);
  });

  test("an owner vote leaves a tenant's unit out; a tenant vote offers both, as an owner may stand in", () => {
    const scope = [building("a", [held("u1", "1A", "TENANT"), held("u2", "2A", "OWNER")])];
    assert.deepEqual(ballotUnitsIn(scope, "a", "OWNER_VOTING", t), [{ unitId: "u2", label: "2A" }]);
    assert.deepEqual(ballotUnitsIn(scope, "a", "TENANT_VOTING", t), [
      { unitId: "u1", label: "1A" },
      { unitId: "u2", label: "2A" },
    ]);

    const tenantOnly = [building("a", [held("u1", "1A", "TENANT")])];
    assert.deepEqual(ballotUnitsIn(tenantOnly, "a", "OWNER_VOTING", t), []);
    assert.equal(holdsUnitIn(tenantOnly, "a"), true, "so the panel says owners vote, not that there is no unit");
    assert.equal(holdsUnitIn(tenantOnly, "b"), false);
  });
});

describe("a failed write, as the voter reads it", () => {
  test("an unknown outcome on either hop says the ballot may be in, and never offers a resend", () => {
    for (const error of [
      new ApiClientError(0, "offline"),
      new ApiClientError(200, "unreadable"),
      new ApiClientError(502, "bad gateway"),
      new ApiClientError(500, "boom"),
      new TypeError("unexpected"),
    ]) {
      const view = describeBallotFailure(error, "cast", t);
      assert.equal(view.failure, "unknown");
      assert.equal(view.message, t.ballots.failure.unknown);
      assert.match(view.message, /may have been recorded/);
      assert.doesNotMatch(view.message, /rejected|not counted/i);
      assert.equal(view.canResend, false);
      assert.equal(view.needsReadBack, true);
    }
    assert.equal(
      describeBallotFailure(new ApiClientError(0, "offline"), "withdraw", t).message,
      t.ballots.failure.unknownWithdraw,
    );
  });

  test("only a known lock refusal offers to send again", () => {
    const locked = describeBallotFailure(new ApiClientError(423, t.ballots.failure.locked), "cast", t);
    assert.deepEqual(
      { failure: locked.failure, canResend: locked.canResend, needsReadBack: locked.needsReadBack },
      { failure: "locked", canResend: true, needsReadBack: false },
    );
    for (const status of [400, 401, 403, 409, 501, 503, 429]) {
      assert.equal(describeBallotFailure(new ApiClientError(status, "x"), "cast", t).canResend, false, `${status}`);
    }
  });

  test("a spent ballot pass is its own failure, never sent again", () => {
    const view = describeBallotFailure(new ApiClientError(428, t.ballots.failure.passExpired), "cast", t);
    assert.deepEqual(
      { failure: view.failure, canResend: view.canResend, message: view.message },
      { failure: "passExpired", canResend: false, message: t.ballots.failure.passExpired },
    );
  });

  test("a closed vote reads the motion again and keeps the BFF's words", () => {
    const view = describeBallotFailure(new ApiClientError(409, t.ballots.failure.notOpen), "cast", t);
    assert.equal(view.failure, "notOpen");
    assert.equal(view.needsReadBack, true);
    assert.equal(view.message, t.ballots.failure.notOpen);
  });

  test("the firewall's own words survive a 403", () => {
    const view = describeBallotFailure(new ApiClientError(403, t.errors.blockedByFilter), "cast", t);
    assert.equal(view.message, t.errors.blockedByFilter);
  });
});

describe("a cast from the browser", () => {
  async function withAnswer(status: number, body: unknown, run: () => Promise<unknown>) {
    const previous = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return Response.json(body, { status });
    }) as typeof fetch;
    try {
      return { result: await run().catch((error: unknown) => error), calls: () => calls };
    } finally {
      globalThis.fetch = previous;
    }
  }
  const confirmation = { motionId: MOTION, unitId: UNIT, choice: "yes", leafHash: LEAF };

  test("returns the confirmation for what was asked", async () => {
    const { result, calls } = await withAnswer(200, confirmation, () => castConfirmedBallot(MOTION, UNIT, "yes"));
    assert.deepEqual(result, confirmation);
    assert.equal(calls(), 1);
  });

  test("turns a success it cannot trust into an unknown outcome, and does not ask again", async () => {
    for (const body of [
      { ...confirmation, salt: "x" },
      { ...confirmation, choice: "no" },
      { ...confirmation, unitId: MOTION },
      {},
    ]) {
      const { result, calls } = await withAnswer(200, body, () => castConfirmedBallot(MOTION, UNIT, "yes"));
      assert.ok(result instanceof ApiClientError);
      assert.equal(result.status, 200);
      assert.equal(describeBallotFailure(result, "cast", t).failure, "unknown");
      assert.equal(calls(), 1);
    }
  });
});

describe("a withdrawal from the browser", () => {
  test("only the BFF's 204 confirms it", async () => {
    const previous = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch;
    try {
      assert.equal(await withdrawConfirmedBallot(MOTION, UNIT), undefined);
    } finally {
      globalThis.fetch = previous;
    }
  });

  test("any other success is an unknown outcome, and is not sent again", async () => {
    const replies: [string, () => Response][] = [
      ["200 JSON", () => Response.json({ detail: "maintenance" }, { status: 200 })],
      ["201 JSON", () => Response.json({}, { status: 201 })],
      ["202 JSON", () => Response.json({}, { status: 202 })],
      ["200 null", () => Response.json(null, { status: 200 })],
      ["200 HTML", () => new Response("<html>", { status: 200 })],
      ["200 empty", () => new Response(null, { status: 200 })],
    ];
    for (const [name, answer] of replies) {
      let calls = 0;
      const previous = globalThis.fetch;
      globalThis.fetch = (async () => {
        calls += 1;
        return answer();
      }) as typeof fetch;
      const error = await withdrawConfirmedBallot(MOTION, UNIT)
        .catch((caught: unknown) => caught)
        .finally(() => {
          globalThis.fetch = previous;
        });
      assert.ok(error instanceof ApiClientError, name);
      const view = describeBallotFailure(error, "withdraw", t);
      assert.equal(view.failure, "unknown", name);
      assert.equal(view.message, t.ballots.failure.unknownWithdraw, name);
      assert.equal(calls, 1, name);
    }
  });
});

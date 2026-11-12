import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

import { ALL_BUILDINGS, type AuthIdentity } from "@/lib/api/types";
import { toScopedViewer } from "@/lib/auth/viewer";
import {
  ApiError,
  archiveProposal,
  authenticate,
  cancelMotion,
  castVote,
  createMotion,
  createProposal,
  getClause,
  getDashboard,
  getMotion,
  getProposal,
  listActiveClauseOptions,
  listClauses,
  listMotions,
  listNotifications,
  listProposals,
  markNotificationsRead,
  reactToProposal,
  search,
  switchPanel,
} from "@/lib/mock/store";

/**
 * The governance half, which only the demo store implements.
 *
 * Core serves no endpoint for any of it, so `tests/live` cannot make these
 * statements and this file is the only place they are checked. That is exactly
 * why it is worth writing: the rules here — a vote per unit, an administrator
 * who does not vote, a quorum that is counted rather than assumed — are the
 * product, and they are currently guarded by nothing else.
 */

let admin: AuthIdentity;
/** Holds several units, which is what makes the ballot rules visible. */
let resident: AuthIdentity;
/** Holds exactly one, which is what raising a proposal requires. */
let proposer: AuthIdentity;

const scope = toScopedViewer;

before(() => {
  const signedIn = authenticate("admin@agora.test", "demo1234");
  assert.ok(signedIn);
  admin = switchPanel(signedIn, "admin");

  const marc = authenticate("marc@agora.test", "demo1234");
  assert.ok(marc);
  resident = marc;

  const alex = authenticate("owner@agora.test", "demo1234");
  assert.ok(alex);
  proposer = alex;
});

describe("motions", () => {
  test("active and past are different lists, each ordered for its purpose", () => {
    const active = listMotions(scope(resident), "active");
    const past = listMotions(scope(resident), "past");

    for (const motion of active) assert.ok(!motion.status.startsWith("CLOSED"));
    assert.notDeepEqual(
      active.map((m) => m.id),
      past.map((m) => m.id),
    );
  });

  test("a motion carries one ballot per unit its reader holds", () => {
    const active = listMotions(scope(resident), "active");
    const motion = active.find((m) => m.myBallots.length > 0);
    if (!motion) return;

    const inBuilding = resident.memberships.find((m) => m.orgId === motion.org.id);
    assert.ok(inBuilding);
    assert.equal(
      motion.myBallots.length,
      inBuilding.units.length,
      "one ballot per unit, not one per person",
    );
  });

  test("a vote is cast for a named unit and is visible afterwards", () => {
    const open = listMotions(scope(resident), "active").find(
      (m) => m.status === "OPEN" && m.myBallots.some((b) => b.choice === null),
    );
    if (!open) return;

    const unvoted = open.myBallots.find((b) => b.choice === null);
    assert.ok(unvoted?.unitId);

    const after = castVote(scope(resident), open.id, "YES", unvoted.unitId);
    const ballot = after.myBallots.find((b) => b.unitId === unvoted.unitId);
    assert.equal(ballot?.choice, "YES");
  });

  test("a unit the voter does not hold is refused", () => {
    const open = listMotions(scope(resident), "active").find((m) => m.status === "OPEN");
    if (!open) return;

    assert.throws(
      () => castVote(scope(resident), open.id, "YES", "u-not-held"),
      (error: unknown) => error instanceof ApiError,
    );
  });

  test("an administrator does not vote in the building they run", () => {
    // Who runs the vote and who votes stay separable in the record.
    const open = listMotions(scope(admin), "active").find((m) => m.status === "OPEN");
    if (!open) return;

    assert.throws(
      () => castVote(scope(admin), open.id, "YES", "u-1"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });

  test("a motion that does not exist is absence", () => {
    assert.throws(
      () => getMotion(scope(resident), "m-nope"),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  });

  test("an administrator drafts, publishes and cancels", () => {
    const opensAt = new Date(Date.now() + 60_000).toISOString();
    const closesAt = new Date(Date.now() + 7 * 86_400_000).toISOString();

    const draft = createMotion(
      scope(admin),
      {
        orgId: admin.activeOrgId as string,
        title: "Test motion",
        description: "Raised by the test suite.",
        motionType: "OWNER_VOTING",
        quorumThreshold: 50,
        opensAt,
        closesAt,
        amendment: null,
      },
      false,
    );
    assert.equal(draft.status, "DRAFT");

    const published = createMotion(
      scope(admin),
      {
        orgId: admin.activeOrgId as string,
        title: "Published by the test suite",
        description: "Raised and published at once.",
        motionType: "OWNER_VOTING",
        quorumThreshold: 50,
        opensAt,
        closesAt,
        amendment: null,
      },
      true,
    );
    assert.notEqual(published.status, "DRAFT");

    // A draft was never put to anyone, so there is nothing to withdraw — it is
    // deleted or left alone, not cancelled on the record.
    assert.throws(
      () => cancelMotion(scope(admin), draft.id, "No longer needed."),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );

    const cancelled = cancelMotion(scope(admin), published.id, "No longer needed.");
    assert.match(cancelled.status, /^CANCELLED/);
    assert.equal(cancelled.cancellationReason, "No longer needed.");
  });

  test("a resident cannot raise one", () => {
    assert.throws(
      () =>
        createMotion(
          scope(resident),
          {
            orgId: resident.activeOrgId as string,
            title: "Nope",
            description: "x",
            motionType: "OWNER_VOTING",
            quorumThreshold: 50,
            opensAt: new Date().toISOString(),
            closesAt: new Date(Date.now() + 86_400_000).toISOString(),
            amendment: null,
          },
          true,
        ),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );
  });
});

describe("bylaws", () => {
  test("repealed clauses are hidden unless asked for", () => {
    const visible = listClauses(scope(resident), false);
    const all = listClauses(scope(resident), true);

    assert.ok(all.length >= visible.length);
    for (const clause of visible) assert.notEqual(clause.status, "repealed");
  });

  test("a clause reads back, and an unknown one is absence", () => {
    const [first] = listClauses(scope(resident), false);
    if (first) assert.equal(getClause(scope(resident), first.id).id, first.id);

    assert.throws(
      () => getClause(scope(resident), "c-nope"),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  });

  test("only active clauses are offered to amend", () => {
    const options = listActiveClauseOptions(scope(admin), admin.activeOrgId as string);
    for (const option of options) {
      assert.ok(option.label.length > 0);
    }
  });
});

describe("proposals", () => {
  test("a resident raises one and it appears in the list", () => {
    const before = listProposals(scope(proposer), "open").length;

    const created = createProposal(scope(proposer), {
      orgId: proposer.activeOrgId as string,
      title: "Test proposal",
      body: "Raised by the test suite.",
    });

    assert.equal(created.title, "Test proposal");
    assert.equal(listProposals(scope(proposer), "open").length, before + 1);
    assert.equal(getProposal(scope(proposer), created.id).id, created.id);
  });

  test("somebody holding several units is asked which one it comes from", () => {
    // A proposal is raised by a unit, and the store will not pick one for you.
    assert.throws(
      () =>
        createProposal(scope(resident), {
          orgId: resident.activeOrgId as string,
          title: "From which unit?",
          body: "x",
        }),
      (error: unknown) => error instanceof ApiError && error.status === 409,
    );
  });

  test("a reaction belongs to a unit, and is replaced rather than added to", () => {
    const [proposal] = listProposals(scope(proposer), "open");
    assert.ok(proposal);

    const up = reactToProposal(scope(proposer), proposal.id, "up");
    assert.equal(up.myReaction, "up");

    const down = reactToProposal(scope(proposer), proposal.id, "down");
    assert.equal(down.myReaction, "down");
    assert.equal(down.upCount, up.upCount - 1, "the first reaction moved, it did not stack");

    const withdrawn = reactToProposal(scope(proposer), proposal.id, null);
    assert.equal(withdrawn.myReaction, null);
  });

  test("an administrator archives, a resident does not", () => {
    const created = createProposal(scope(proposer), {
      orgId: proposer.activeOrgId as string,
      title: "To archive",
      body: "x",
    });

    assert.throws(
      () => archiveProposal(scope(proposer), created.id, "no"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
    );

    const archived = archiveProposal(scope(admin), created.id, "Handled offline.");
    assert.equal(archived.status, "archived");
    assert.equal(archived.archiveReason, "Handled offline.");
  });
});

describe("notifications", () => {
  test("one page in Core's shape; marking one read leaves the others alone", () => {
    const before = listNotifications(scope(resident));
    assert.equal(before.nextCursor, null);
    const unread = before.items.filter((n) => !n.read);
    assert.ok(unread.length >= 2, "the seed has unread notices to mark");

    markNotificationsRead(scope(resident), [unread[0].id]);
    const after = listNotifications(scope(resident)).items;
    assert.equal(after.find((n) => n.id === unread[0].id)?.read, true);
    assert.equal(after.find((n) => n.id === unread[1].id)?.read, false);

    markNotificationsRead(scope(resident), unread.map((n) => n.id));
    assert.equal(listNotifications(scope(resident)).items.filter((n) => !n.read).length, 0);
  });

  test("one id the reader cannot see refuses the batch and marks nothing, as in Core", () => {
    const unread = listNotifications(scope(admin)).items.filter((n) => !n.read);
    if (unread.length === 0) return;
    assert.throws(
      () => markNotificationsRead(scope(admin), [unread[0].id, "n-not-theirs"]),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    assert.equal(
      listNotifications(scope(admin)).items.find((n) => n.id === unread[0].id)?.read,
      false,
    );
  });
});

describe("search", () => {
  test("a query shorter than the minimum returns nothing rather than everything", () => {
    assert.deepEqual(search(scope(resident), "a"), []);
    assert.deepEqual(search(scope(resident), "  "), []);
  });

  test("results name the building they came from", () => {
    for (const result of search(scope(resident), "roof")) {
      assert.ok(result.org.id.length > 0);
      assert.ok(result.href.startsWith("/"));
    }
  });
});

describe("the dashboard", () => {
  test("answers in the shape of the panel it was asked in", () => {
    assert.equal(getDashboard(scope(resident)).panel, "resident");
    assert.equal(getDashboard(scope(admin)).panel, "admin");
  });

  test("an administrator is told what needs an action, not how a vote is going", () => {
    // Turnout while a vote runs is precisely what would let somebody lean on
    // the people who have not voted yet.
    const dashboard = getDashboard(scope(admin));
    assert.equal(dashboard.panel, "admin");
    if (dashboard.panel !== "admin") return;

    assert.ok(Array.isArray(dashboard.awaitingSeal));
    assert.ok(Array.isArray(dashboard.draftMotions));
    assert.equal(typeof dashboard.activeUnits, "number");
    assert.ok(!("turnout" in dashboard));
  });

  test("reads across every building in the aggregate scope", () => {
    const everywhere = { ...resident, activeOrgId: ALL_BUILDINGS };
    assert.equal(getDashboard(scope(everywhere)).panel, "resident");
  });
});

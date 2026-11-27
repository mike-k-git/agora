import { en } from "@/lib/i18n/en";
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  coreMotionCreateBodySchema,
  coreMotionPageSchema,
  coreMotionPatchBodySchema,
  coreMotionSchema,
  hasMinimumVotingWindow,
  localToUtcIso,
  motionDraftFormSchema,
  motionViewSchema,
  percentToRatio,
  ratioToPercent,
  toCoreMotionCreateBody,
  toCoreMotionPatchBody,
  toMotionDraftFormValues,
  toMotionPageView,
  toMotionView,
  utcIsoToLocal,
  type CoreMotion,
  type MotionDraftFormValues,
  passingConsequence,
} from "@/lib/schemas/motion-draft";

const core: CoreMotion = {
  id: "motion-1",
  organizationId: "org-1",
  title: "Bike rack",
  description: "Install a rack in the courtyard.",
  status: "DRAFT",
  voteType: "OWNER_VOTING",
  quorumThreshold: "0.5000",
  passingThreshold: "0.3333",
  opensAt: "2026-12-01T10:00:00.000Z",
  closesAt: "2026-12-01T10:30:00.000Z",
  createdAt: "2026-11-03T08:00:00.000Z",
  updatedAt: "2026-11-03T08:00:00.000Z",
  publishedAt: null,
};

const form: MotionDraftFormValues = {
  orgId: "org-1",
  title: "Bike rack",
  description: "Install a rack in the courtyard.",
  voteType: "OWNER_VOTING",
  quorumPercent: "50",
  passingPercent: "33.33",
  opensAt: utcIsoToLocal("2026-12-01T10:00:00.000Z"),
  closesAt: utcIsoToLocal("2026-12-01T10:30:00.000Z"),
};

const errorsOf = (values: MotionDraftFormValues) => {
  const result = motionDraftFormSchema(en).safeParse(values);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
};

describe("thresholds", () => {
  test("percent to Core's four-decimal ratio, exactly", () => {
    assert.equal(percentToRatio("50"), "0.5000");
    assert.equal(percentToRatio("100"), "1.0000");
    assert.equal(percentToRatio("0"), "0.0000");
    assert.equal(percentToRatio("33.33"), "0.3333");
    assert.equal(percentToRatio("5.5"), "0.0550");
    assert.equal(percentToRatio("0.07"), "0.0007");
    // 0.07 * 100 and friends are where a float would drift.
    assert.equal(percentToRatio("28.57"), "0.2857");
  });

  test("anything else is refused, never rounded", () => {
    for (const value of ["", "abc", "-1", "100.01", "101", "33.333", "1e2", "1,5"]) {
      assert.equal(percentToRatio(value), null, value);
    }
  });

  test("every four-decimal ratio survives the way back", () => {
    for (let hundredths = 0; hundredths <= 10_000; hundredths += 37) {
      const ratio =
        hundredths === 10_000 ? "1.0000" : `0.${String(hundredths).padStart(4, "0")}`;
      assert.equal(percentToRatio(ratioToPercent(ratio)), ratio);
    }
    assert.equal(ratioToPercent("0.5000"), "50");
    assert.equal(ratioToPercent("1.0000"), "100");
    assert.equal(ratioToPercent("0.0550"), "5.5");
    assert.equal(ratioToPercent("0.0000"), "0");
  });
});

describe("what a passing threshold means", () => {
  test("each range says its consequence, at the edges too", () => {
    assert.equal(passingConsequence("0.01"), "belowHalf");
    assert.equal(passingConsequence("1"), "belowHalf");
    assert.equal(passingConsequence("49.99"), "belowHalf");
    assert.equal(passingConsequence("50"), "tie");
    assert.equal(passingConsequence(" 50.00 "), "tie");
    assert.equal(passingConsequence("50.01"), "majority");
    assert.equal(passingConsequence("99.99"), "majority");
    assert.equal(passingConsequence("100"), "unanimous");
  });

  test("no consequence while the value is not a threshold", () => {
    for (const value of ["", "0", "0.00", "x", "100.01", "33.333"]) {
      assert.equal(passingConsequence(value), null, value);
    }
  });
});

describe("the voting window", () => {
  test("exactly 30 minutes passes, and 29:59.999 fails", () => {
    const opens = "2026-12-01T10:00:00.000Z";
    assert.equal(hasMinimumVotingWindow(opens, "2026-12-01T10:30:00.000Z"), true);
    assert.equal(hasMinimumVotingWindow(opens, "2026-12-01T10:29:59.999Z"), false);
    assert.equal(hasMinimumVotingWindow("nonsense", opens), false);
  });

  test("local form times survive the way to UTC and back", () => {
    const iso = "2026-12-01T10:00:00.000Z";
    assert.equal(localToUtcIso(utcIsoToLocal(iso)), iso);
    assert.equal(localToUtcIso("not a date"), null);
  });
});

describe("the form", () => {
  test("a complete draft passes", () => {
    assert.deepEqual(errorsOf(form), []);
  });

  test("quorum may be 0, the passing threshold may not", () => {
    assert.deepEqual(errorsOf({ ...form, quorumPercent: "0" }), []);
    assert.deepEqual(errorsOf({ ...form, passingPercent: "0" }), ["passingPercent"]);
  });

  test("a bad threshold, a short window and empty text are refused", () => {
    assert.deepEqual(errorsOf({ ...form, quorumPercent: "33.333" }), ["quorumPercent"]);
    assert.deepEqual(errorsOf({ ...form, passingPercent: "x" }), ["passingPercent"]);
    assert.deepEqual(
      errorsOf({ ...form, closesAt: utcIsoToLocal("2026-12-01T10:29:00.000Z") }),
      ["closesAt"],
    );
    assert.deepEqual(errorsOf({ ...form, title: "   " }), ["title"]);
    assert.deepEqual(errorsOf({ ...form, title: "x".repeat(256) }), ["title"]);
    assert.deepEqual(errorsOf({ ...form, description: "a\u0000b" }), ["description"]);
    assert.deepEqual(errorsOf({ ...form, opensAt: "" }), ["opensAt"]);
    assert.deepEqual(errorsOf({ ...form, closesAt: "soon" }), ["closesAt"]);
    assert.deepEqual(errorsOf({ ...form, opensAt: "soon" }), ["opensAt"]);
    assert.deepEqual(errorsOf({ ...form, orgId: "" }), ["orgId"]);
  });

  test("the form asks no more of a short title and description than Core does", () => {
    assert.deepEqual(errorsOf({ ...form, title: "x", description: "y" }), []);
  });
});

describe("the request bodies", () => {
  test("create maps the form to exactly what Core's strict body takes", () => {
    const body = toCoreMotionCreateBody(form);
    assert.deepEqual(body, {
      organizationId: "org-1",
      title: "Bike rack",
      description: "Install a rack in the courtyard.",
      voteType: "OWNER_VOTING",
      quorumThreshold: "0.5000",
      passingThreshold: "0.3333",
      opensAt: "2026-12-01T10:00:00.000Z",
      closesAt: "2026-12-01T10:30:00.000Z",
    });
    assert.equal(coreMotionCreateBodySchema.safeParse(body).success, true);
  });

  test("create refuses the old publish flag and amendment", () => {
    const body = toCoreMotionCreateBody(form);
    assert.equal(coreMotionCreateBodySchema.safeParse({ ...body, publish: true }).success, false);
    assert.equal(coreMotionCreateBodySchema.safeParse({ ...body, amendment: null }).success, false);
  });

  test("an unvalidated form is never sent as a guess", () => {
    assert.throws(() => toCoreMotionCreateBody({ ...form, passingPercent: "x" }));
  });

  const saved = toMotionView(core, null);

  test("patch sends only what changed", () => {
    assert.deepEqual(toCoreMotionPatchBody({ ...form, title: "New title" }, saved), {
      title: "New title",
    });
    assert.deepEqual(toCoreMotionPatchBody({ ...form, quorumPercent: "25" }, saved), {
      quorumThreshold: "0.2500",
    });
    assert.deepEqual(
      toCoreMotionPatchBody(
        {
          ...form,
          description: "Other",
          voteType: "TENANT_VOTING",
          passingPercent: "60",
          opensAt: utcIsoToLocal("2026-12-01T11:00:00.000Z"),
          closesAt: utcIsoToLocal("2026-12-01T12:00:00.000Z"),
        },
        saved,
      ),
      {
        description: "Other",
        voteType: "TENANT_VOTING",
        passingThreshold: "0.6000",
        opensAt: "2026-12-01T11:00:00.000Z",
        closesAt: "2026-12-01T12:00:00.000Z",
      },
    );
  });

  test("patch with nothing changed is no request at all", () => {
    assert.equal(toCoreMotionPatchBody(form, saved), null);
    assert.equal(toCoreMotionPatchBody(toMotionDraftFormValues(saved), saved), null);
    assert.equal(toCoreMotionPatchBody({ ...form, quorumPercent: "50.00" }, saved), null);
  });

  test("seconds the form cannot show are not overwritten", () => {
    const withSeconds = toMotionView({ ...core, opensAt: "2026-12-01T10:00:30.000Z" }, null);
    assert.deepEqual(
      toCoreMotionPatchBody(
        { ...toMotionDraftFormValues(withSeconds), title: "New title" },
        withSeconds,
      ),
      { title: "New title" },
    );
  });

  test("patch refuses an empty body and the organization", () => {
    assert.equal(coreMotionPatchBodySchema.safeParse({}).success, false);
    assert.equal(coreMotionPatchBodySchema.safeParse({ title: "x" }).success, true);
    assert.equal(
      coreMotionPatchBodySchema.safeParse({ organizationId: "org-2" }).success,
      false,
    );
  });
});

describe("Core motion to what the screens read", () => {
  test("a draft is editable, and its thresholds read as percentages", () => {
    const view = toMotionView(core, "Harbour Lane 7");
    assert.deepEqual(view, {
      id: "motion-1",
      orgId: "org-1",
      orgName: "Harbour Lane 7",
      title: "Bike rack",
      description: "Install a rack in the courtyard.",
      status: "DRAFT",
      voteType: "OWNER_VOTING",
      quorumPercent: "50",
      passingPercent: "33.33",
      opensAt: "2026-12-01T10:00:00.000Z",
      closesAt: "2026-12-01T10:30:00.000Z",
      publishedAt: null,
      isEditableDraft: true,
    });
    assert.equal(motionViewSchema.safeParse(view).success, true);
  });

  test("only a DRAFT is editable, and a null publishedAt stays null", () => {
    for (const status of ["IN_PROGRESS", "PUBLISHED", "OPEN", "CLOSED_YES"] as const) {
      assert.equal(toMotionView({ ...core, status }, null).isEditableDraft, false, status);
    }
    assert.equal(toMotionView({ ...core, status: "PUBLISHED" }, null).publishedAt, null);
  });

  test("no vote, turnout, eligibility or result field appears", () => {
    const keys = Object.keys(toMotionView(core, null));
    for (const absent of ["myBallots", "isEligible", "decision", "turnout", "yesWeight"]) {
      assert.equal(keys.includes(absent), false, absent);
    }
  });

  test("the page keeps Core's envelope, and its cursor stays opaque", () => {
    const page = coreMotionPageSchema.parse({ items: [core], nextCursor: "opaque==" });
    const view = toMotionPageView(page, null);
    assert.equal(view.items[0].id, "motion-1");
    assert.equal(view.nextCursor, "opaque==");
    assert.equal(coreMotionPageSchema.safeParse([core]).success, false);
  });

  test("a broken threshold is a broken contract", () => {
    assert.equal(coreMotionSchema.safeParse({ ...core, quorumThreshold: "0.5" }).success, false);
    assert.equal(coreMotionSchema.safeParse({ ...core, quorumThreshold: 0.5 }).success, false);
    assert.equal(coreMotionSchema.safeParse({ ...core, status: "UNKNOWN" }).success, false);
  });
});

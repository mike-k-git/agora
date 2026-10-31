import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { InvalidMotionDraftError, validateMotionDraft, validateMotionPatch } from "../../src/modules/motions/draft-input";

const input = {
  organizationId: randomUUID(), title: "Install a bike rack", description: "YES approves installation; NO retains the current layout.",
  voteType: "OWNER_VOTING" as const, quorumThreshold: "0.5000", passingThreshold: "0.6600",
  opensAt: new Date("2026-11-01T12:00:00.000Z"), closesAt: new Date("2026-11-03T12:00:00.000Z"),
};

test("domain draft and patch reject NUL without stripping it; ordinary Unicode and literal escapes remain unchanged", () => {
  for (const field of ["title", "description"] as const) {
    for (const value of ["\u0000private", "private\u0000text", "private\u0000"]) {
      assert.throws(() => validateMotionDraft({ ...input, [field]: value }), InvalidMotionDraftError);
      assert.throws(() => validateMotionPatch({ [field]: value }), InvalidMotionDraftError);
    }
    for (const value of ["Café — 東京 🗳", String.raw`literal \u0000`, "line one\nline two\tend"]) {
      assert.equal(validateMotionDraft({ ...input, [field]: value })[field], value);
      assert.equal(validateMotionPatch({ [field]: value })[field], value);
    }
  }
  assert.equal(validateMotionDraft({ ...input, title: "x".repeat(255), description: "x".repeat(3000) }).description.length, 3000,
    "no unagreed description cap");
});

test("draft validation preserves exact decision ratios and dates without mutating input", () => {
  const prepared = validateMotionDraft({ ...input, organizationId: input.organizationId.toUpperCase(), title: ` ${input.title} ` });
  assert.equal(prepared.organizationId, input.organizationId);
  assert.equal(prepared.title, input.title);
  assert.equal(prepared.passingThreshold, "0.6600");
  assert.equal(prepared.quorumThreshold, "0.5000");
  assert.equal(prepared.opensAt.toISOString(), input.opensAt.toISOString());
  assert.equal(input.title, "Install a bike rack");
  assert.equal(validateMotionDraft({ ...input, quorumThreshold: "0.0000", passingThreshold: "1.0000" }).passingThreshold, "1.0000");
});

test("draft validation rejects ambiguous percentages and never silently rounds", () => {
  for (const value of ["50", "0.5", "0.50000", "0.50001", "-0.1000", "1.0001", "NaN", "0.5000\n"]) {
    assert.throws(() => validateMotionDraft({ ...input, quorumThreshold: value }), InvalidMotionDraftError);
    assert.throws(() => validateMotionDraft({ ...input, passingThreshold: value }), InvalidMotionDraftError);
  }
  assert.throws(() => validateMotionDraft({ ...input, passingThreshold: "0.0000" }), InvalidMotionDraftError);
});

test("draft validation rejects invalid text, references, time ordering and caller-owned lifecycle fields", () => {
  for (const invalid of [
    { ...input, title: " " }, { ...input, title: "x".repeat(256) }, { ...input, description: " " },
    { ...input, organizationId: "not-an-id" }, { ...input, opensAt: new Date(NaN) },
    { ...input, closesAt: input.opensAt }, { ...input, opensAt: input.closesAt },
    { ...input, status: "OPEN" }, { ...input, createdByUserId: randomUUID() }, { ...input, publish: true },
  ]) {
    assert.throws(() => validateMotionDraft(invalid), InvalidMotionDraftError);
  }
});

test("draft validation enforces exactly 30 scheduled minutes without moving dates or consulting now", () => {
  for (const duration of [0, -1, 1, 1_799_999]) {
    assert.throws(() => validateMotionDraft({ ...input, closesAt: new Date(input.opensAt.getTime() + duration) }), InvalidMotionDraftError);
  }
  for (const opensAt of [new Date("2000-01-01T00:00:00.999Z"), input.opensAt]) {
    for (const duration of [1_800_000, 1_800_001, 86_400_000]) {
      const closesAt = new Date(opensAt.getTime() + duration);
      const prepared = validateMotionDraft({ ...input, opensAt, closesAt });
      assert.equal(prepared.opensAt.getTime(), opensAt.getTime());
      assert.equal(prepared.closesAt.getTime(), closesAt.getTime());
      assert.equal(opensAt.getTime() + duration, closesAt.getTime());
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";

import { toAmendment } from "@/lib/schemas/motion";
import { cn } from "@/lib/utils";

test("motion amendment conversion handles every form kind", () => {
  const base = {
    orgId: "org",
    title: "A descriptive motion title",
    description: "A description that is long enough for the form.",
    motionType: "OWNER_VOTING" as const,
    quorumThreshold: 50,
    opensAt: "2026-01-01T10:00",
    closesAt: "2026-01-02T10:00",
    clauseId: "clause",
    proposedText: "new text",
    newClauseNumber: "4.1",
    newClauseTitle: "New clause",
  };
  assert.deepEqual(toAmendment({ ...base, amendmentKind: "none" }), null);
  assert.deepEqual(toAmendment({ ...base, amendmentKind: "amend" }), {
    kind: "amend",
    clauseId: "clause",
    proposedText: "new text",
  });
  assert.deepEqual(toAmendment({ ...base, amendmentKind: "repeal" }), {
    kind: "repeal",
    clauseId: "clause",
  });
  assert.deepEqual(toAmendment({ ...base, amendmentKind: "new" }), {
    kind: "new",
    clauseNumber: "4.1",
    title: "New clause",
    proposedText: "new text",
  });
});

test("cn merges class names", () => {
  assert.equal(cn("px-2", false && "hidden", "px-4"), "px-4");
});

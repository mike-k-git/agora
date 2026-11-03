import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { toScopedViewer } from "@/lib/auth/viewer";
import {
  ApiError,
  authenticate,
  createCoreMotionDraft,
  listCoreMotions,
  patchCoreMotionDraft,
  publishCoreMotion,
  readCoreMotion,
  switchPanel,
} from "@/lib/mock/store";
import {
  coreMotionPageSchema,
  coreMotionSchema,
  type CoreMotionCreateBody,
} from "@/lib/schemas/motion-draft";

function signIn(email: string) {
  const identity = authenticate(email, "demo1234");
  assert.ok(identity, `${email} signs in`);
  return identity;
}

const adminIdentity = switchPanel(signIn("admin@agora.test"), "admin");
const admin = toScopedViewer(adminIdentity);
const orgId = adminIdentity.activeOrgId as string;
const resident = toScopedViewer(signIn("owner@agora.test"));

const body = (title: string): CoreMotionCreateBody => ({
  organizationId: orgId,
  title,
  description: "Decide this.",
  voteType: "OWNER_VOTING",
  quorumThreshold: "0.2500",
  passingThreshold: "0.3333",
  opensAt: "2027-01-01T10:00:00.000Z",
  closesAt: "2027-01-01T10:30:00.000Z",
});

function refusedWith(status: number, run: () => unknown): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    return true;
  });
}

describe("motion drafts in the demo store", () => {
  test("every answer is exactly Core's DTO", () => {
    const created = createCoreMotionDraft(admin, body("Shape"));
    assert.deepEqual(coreMotionSchema.strict().parse(created), created);
    assert.equal(created.status, "DRAFT");
    assert.equal(created.quorumThreshold, "0.2500");
    assert.equal(created.passingThreshold, "0.3333");
    assert.equal(created.publishedAt, null);
  });

  test("a window under 30 minutes is refused, on create and on save", () => {
    refusedWith(400, () =>
      createCoreMotionDraft(admin, { ...body("Short"), closesAt: "2027-01-01T10:29:59.999Z" }),
    );
    const draft = createCoreMotionDraft(admin, body("Window"));
    refusedWith(400, () =>
      patchCoreMotionDraft(admin, draft.id, { closesAt: "2027-01-01T10:29:59.999Z" }),
    );
    assert.equal(readCoreMotion(admin, draft.id).closesAt, draft.closesAt);
  });

  test("a partial save keeps everything else", () => {
    const draft = createCoreMotionDraft(admin, body("Before"));
    const saved = patchCoreMotionDraft(admin, draft.id, { title: "After" });
    assert.equal(saved.title, "After");
    assert.equal(saved.quorumThreshold, draft.quorumThreshold);
    assert.equal(saved.opensAt, draft.opensAt);
    const again = patchCoreMotionDraft(admin, draft.id, {
      description: "New",
      voteType: "TENANT_VOTING",
      quorumThreshold: "0.1000",
      passingThreshold: "0.9000",
      opensAt: "2027-02-01T10:00:00.000Z",
      closesAt: "2027-02-01T11:00:00.000Z",
    });
    assert.equal(again.voteType, "TENANT_VOTING");
    assert.equal(again.quorumThreshold, "0.1000");
    assert.equal(again.passingThreshold, "0.9000");
  });

  test("publishing is final: a replay is the same 200, and an edit is a 409", () => {
    const draft = createCoreMotionDraft(admin, body("Publish"));
    const published = publishCoreMotion(admin, draft.id);
    assert.equal(published.status, "PUBLISHED");
    assert.ok(published.publishedAt);

    assert.deepEqual(publishCoreMotion(admin, draft.id), published);
    refusedWith(409, () => patchCoreMotionDraft(admin, draft.id, { title: "Late" }));
    assert.equal(readCoreMotion(admin, draft.id).title, "Publish");
  });

  test("a motion past publication cannot be published again", () => {
    const closed = listCoreMotions(admin, orgId, "past").items[0];
    assert.ok(closed, "the seed holds a past motion");
    refusedWith(409, () => publishCoreMotion(admin, closed.id));
  });

  test("a resident cannot see a draft, and gets the same 404 as for nothing", () => {
    const draft = createCoreMotionDraft(admin, body("Hidden"));
    refusedWith(404, () => readCoreMotion(resident, draft.id));
    refusedWith(404, () => readCoreMotion(resident, "m-nope"));
    refusedWith(404, () => patchCoreMotionDraft(resident, draft.id, { title: "x" }));
    refusedWith(404, () => publishCoreMotion(resident, draft.id));
    refusedWith(404, () => createCoreMotionDraft(resident, body("No")));
    refusedWith(404, () => listCoreMotions(resident, orgId, "drafts"));
  });

  test("a resident can read a published motion but not change it", () => {
    const draft = createCoreMotionDraft(admin, body("Public"));
    publishCoreMotion(admin, draft.id);
    assert.equal(readCoreMotion(resident, draft.id).status, "PUBLISHED");
    refusedWith(404, () => publishCoreMotion(resident, draft.id));
  });

  test("lists hold their scope, and page through every row exactly once", () => {
    for (let i = 0; i < 60; i += 1) createCoreMotionDraft(admin, body(`Page ${i}`));

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = coreMotionPageSchema.parse(listCoreMotions(admin, orgId, "drafts", cursor));
      for (const item of page.items) {
        assert.ok(["DRAFT", "IN_PROGRESS"].includes(item.status));
        seen.push(item.id);
      }
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor);

    assert.ok(pages > 1, "more than one page");
    assert.equal(new Set(seen).size, seen.length);
    assert.ok(seen.length >= 60);
    assert.deepEqual(seen, [...seen].sort((a, b) => a.localeCompare(b)));

    for (const item of listCoreMotions(admin, orgId, "active").items) {
      assert.ok(["PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED"].includes(item.status));
    }
  });

  test("a bad cursor and a foreign building are refused", () => {
    refusedWith(400, () =>
      listCoreMotions(admin, orgId, "drafts", Buffer.from("nope").toString("base64url")),
    );
    refusedWith(404, () => listCoreMotions(admin, "org-nope", "active"));
    refusedWith(404, () => readCoreMotion(admin, "m-nope"));
  });
});

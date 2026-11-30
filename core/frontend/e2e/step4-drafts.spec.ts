// Step 4 — Motion drafts (epic #188). Level C checks of cases 4.x in
// tests/CASES.md: the admin's draft form and pages, and what the frontend's
// server (BFF) and Core answer when the form's own checks are skipped.
import { expect, type Page } from "@playwright/test";

import { caseTest, email, open, press, signIn } from "./support";

const ORGANISATION = "E2E Residences";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const building = {
  users: {
    admin: { email: email("admin") },
    owner: { email: email("owner") },
  },
  organizations: {
    org: { name: ORGANISATION, admins: ["admin"], units: { "1A": {} } },
  },
  memberships: [{ user: "owner", organization: "org", unit: "1A", type: "OWNER" }],
};

const withDraft = {
  ...building,
  motions: {
    draft: { organization: "org", admin: "admin", title: "Paint the stairwell", state: "DRAFT" },
  },
};

/** The value a `datetime-local` field shows for `at`, in the browser's (= this machine's) zone. */
function localValue(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** A whole minute, a day ahead: the form shows minutes only. */
function tomorrow(): Date {
  const at = new Date(Date.now() + DAY);
  at.setSeconds(0, 0);
  return at;
}

async function fillDraft(
  page: Page,
  fields: { title: string; quorum?: string; passing?: string; opensAt: Date; closesAt: Date },
) {
  await page.getByLabel("Title").fill(fields.title);
  await page.getByLabel("Description").fill(`${fields.title}, as discussed at the meeting.`);
  await page.getByLabel("Quorum threshold (%)").fill(fields.quorum ?? "50");
  await page.getByLabel("Passing threshold (%)").fill(fields.passing ?? "50");
  await page.getByLabel("Voting opens").fill(localValue(fields.opensAt));
  await page.getByLabel("Voting closes").fill(localValue(fields.closesAt));
}

/** A draft body the way the form sends it (toCoreMotionCreateBody), straight to the BFF. */
function draftBody(orgId: string, change: Record<string, string>) {
  const opensAt = tomorrow();
  return {
    organizationId: orgId,
    title: "Sent around the form",
    description: "The form's own checks are skipped.",
    voteType: "OWNER_VOTING",
    quorumThreshold: "0.5000",
    passingThreshold: "0.5000",
    opensAt: opensAt.toISOString(),
    closesAt: new Date(opensAt.getTime() + 30 * MINUTE).toISOString(),
    ...change,
  };
}

async function postDraft(page: Page, body: object) {
  return page.request.post("/api/motions", {
    headers: { origin: new URL(page.url()).origin },
    data: body,
  });
}

caseTest(
  "4.1",
  "the admin creates a motion; it is saved as DRAFT and nothing else happens",
  building,
  async ({ page }) => {
    await signIn(page, email("admin"));
    await open(page, "/motions/new");
    const opensAt = tomorrow();
    await fillDraft(page, { title: "New bike racks", opensAt, closesAt: new Date(opensAt.getTime() + 7 * DAY) });
    await press(page.getByRole("button", { name: "Save as draft" }));

    await expect(page).toHaveURL(/\/motions\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: "New bike racks" })).toBeVisible();
    await expect(page.getByText("Draft", { exact: true })).toBeVisible();
    // Not published: no reading-period notice, and not in the building's active list.
    await expect(page.getByText(/This motion is published/)).toHaveCount(0);
    await open(page, "/motions");
    await expect(page.getByText("No active motions.")).toBeVisible();
    await press(page.getByRole("tab", { name: "Drafts" }));
    await expect(page.getByText("New bike racks")).toBeVisible();
  },
);

caseTest(
  "4.2",
  "a voting window under 30 minutes is refused; exactly 30 minutes is accepted",
  building,
  async ({ page, world }) => {
    await signIn(page, email("admin"));
    await open(page, "/motions/new");
    const opensAt = tomorrow();
    await fillDraft(page, { title: "Too short", opensAt, closesAt: new Date(opensAt.getTime() + 29 * MINUTE) });
    await press(page.getByRole("button", { name: "Save as draft" }));
    await expect(page.getByText("Voting must stay open for at least 30 minutes.")).toBeVisible();
    await expect(page).toHaveURL(/\/motions\/new$/);

    // Sent around the form's check, the server refuses it too.
    const short = await postDraft(
      page,
      draftBody(world.organizations.org.id, {
        closesAt: new Date(opensAt.getTime() + 29 * MINUTE).toISOString(),
      }),
    );
    expect(short.status(), "POST /api/motions, 29 minutes").toBe(400);

    await fillDraft(page, { title: "Just long enough", opensAt, closesAt: new Date(opensAt.getTime() + 30 * MINUTE) });
    await press(page.getByRole("button", { name: "Save as draft" }));
    await expect(page.getByRole("heading", { name: "Just long enough" })).toBeVisible();
  },
);

caseTest(
  "4.3",
  "thresholds outside their ranges are refused",
  building,
  async ({ page, world }) => {
    await signIn(page, email("admin"));
    await open(page, "/motions/new");
    const opensAt = tomorrow();
    const closesAt = new Date(opensAt.getTime() + 7 * DAY);
    await fillDraft(page, { title: "Bad passing", passing: "0", opensAt, closesAt });
    await press(page.getByRole("button", { name: "Save as draft" }));
    await expect(page.getByText("The passing threshold must be above 0.")).toBeVisible();
    await fillDraft(page, { title: "Bad quorum", quorum: "101", opensAt, closesAt });
    await press(page.getByRole("button", { name: "Save as draft" }));
    await expect(page.getByText("Enter a percentage from 0 to 100, with at most two decimals.")).toBeVisible();
    await expect(page).toHaveURL(/\/motions\/new$/);

    // Sent around the form's checks, the server refuses each one too.
    const orgId = world.organizations.org.id;
    for (const [what, change] of [
      ["passing 0", { passingThreshold: "0.0000" }],
      ["passing above 1", { passingThreshold: "1.0001" }],
      ["quorum above 1", { quorumThreshold: "1.5000" }],
      ["five decimals", { quorumThreshold: "0.50000" }],
    ] as const) {
      const reply = await postDraft(page, draftBody(orgId, change));
      expect(reply.status(), `POST /api/motions, ${what}`).toBe(400);
    }
    // Both ends that are allowed are accepted: passing 1, quorum 0.
    const edges = await postDraft(page, draftBody(orgId, { passingThreshold: "1.0000", quorumThreshold: "0.0000" }));
    expect(edges.status(), "POST /api/motions, passing 1 and quorum 0").toBe(200);
  },
);

caseTest(
  "4.4",
  "the admin edits a draft; the organisation cannot be changed",
  withDraft,
  async ({ page, world }) => {
    const id = world.motions.draft.id;
    await signIn(page, email("admin"));
    await open(page, `/motions/${id}/edit`);
    // The edit form has no building field (the header's building switcher is not the form's).
    await expect(page.getByLabel("Title")).toHaveValue("Paint the stairwell");
    await expect(page.locator("form").getByLabel("Building")).toHaveCount(0);
    await page.getByLabel("Title").fill("Paint the stairwell green");
    await press(page.getByRole("button", { name: "Save changes" }));
    await expect(page).toHaveURL(new RegExp(`/motions/${id}$`));
    await expect(page.getByRole("heading", { name: "Paint the stairwell green" })).toBeVisible();

    // Sent around the form, a new building is refused and the motion stays where it was.
    const move = await page.request.patch(`/api/motions/${id}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { organizationId: "00000000-0000-4000-8000-000000000000" },
    });
    expect(move.status(), "PATCH /api/motions/:id with organizationId").toBe(400);
    const read = await page.request.get(`/api/motions/${id}`);
    expect(((await read.json()) as { orgId: string }).orgId).toBe(world.organizations.org.id);
  },
);

caseTest(
  "4.5",
  "a resident neither lists nor reads a draft",
  withDraft,
  async ({ page, world }) => {
    const id = world.motions.draft.id;
    await signIn(page, email("owner"));
    await open(page, `/motions/${id}`);
    // Core's 404, shown by the page.
    await expect(page.getByRole("alert").getByText(/The motion was not found\. \(HTTP 404\)/)).toBeVisible();
    await expect(page.getByText("Paint the stairwell")).toHaveCount(0);
    // No Drafts tab, and the active and past lists do not hold it.
    await open(page, "/motions");
    await expect(page.getByText("No active motions.")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Drafts" })).toHaveCount(0);
    // Asked directly, the frontend's server answers as if it did not exist.
    const read = await page.request.get(`/api/motions/${id}`);
    expect(read.status(), "GET /api/motions/:id").toBe(404);
    for (const scope of ["drafts", "active", "past"]) {
      const list = await page.request.get(
        `/api/motions?organizationId=${world.organizations.org.id}&scope=${scope}`,
      );
      // Refused, or answered without the draft.
      const body = list.ok() ? await list.text() : "";
      expect(body, `GET /api/motions?scope=${scope}`).not.toContain(id);
    }
  },
);

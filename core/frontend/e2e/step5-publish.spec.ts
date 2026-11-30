// Step 5 — Publish and open (epic #189). Level C checks of cases 5.x in
// tests/CASES.md. Opening needs Core's voting routine: the fixtures insert a
// motion whose 30-minute window is nearly over (state OPENING), and the routine
// opens it within seconds, the way `make seed` makes its closed motions.
import { expect } from "@playwright/test";

import { caseTest, email, notInScope, open, press, signIn } from "./support";

const ORGANISATION = "E2E Residences";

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

const withMotion = (state: "DRAFT" | "PUBLISHED") => ({
  ...building,
  motions: { m: { organization: "org", admin: "admin", title: "Paint the stairwell", state } },
});

const PUBLISHED_NOTICE = /This motion is published and in its reading period/;

caseTest(
  "5.1",
  "publishing a draft makes it PUBLISHED; it does not open voting",
  withMotion("DRAFT"),
  async ({ page, world }) => {
    await signIn(page, email("admin"));
    await open(page, `/motions/${world.motions.m.id}`);
    await press(page.getByRole("button", { name: "Publish", exact: true }));
    await press(page.getByRole("button", { name: "Publish motion" }));
    await expect(page.getByText("Published", { exact: true })).toBeVisible();
    await expect(page.getByText(PUBLISHED_NOTICE)).toBeVisible();
    // Not open: no ballot, and the draft actions are gone.
    await expect(page.getByText("Cast your ballot")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);
  },
);

caseTest(
  "5.2",
  "a published motion cannot be edited",
  withMotion("PUBLISHED"),
  async ({ page, world }) => {
    const id = world.motions.m.id;
    await signIn(page, email("admin"));
    await open(page, `/motions/${id}`);
    await expect(page.getByText(PUBLISHED_NOTICE)).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit draft" })).toHaveCount(0);
    await open(page, `/motions/${id}/edit`);
    await expect(page.getByText("This motion is no longer a draft, so it cannot be edited.")).toBeVisible();
    // Sent around the page, the server refuses the change.
    const edit = await page.request.patch(`/api/motions/${id}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { title: "Changed after publishing" },
    });
    expect(edit.status(), "PATCH /api/motions/:id").toBe(409);
    await open(page, `/motions/${id}`);
    await expect(page.getByRole("heading", { name: "Paint the stairwell" })).toBeVisible();
  },
);

caseTest(
  "5.3",
  "members read a published motion; it carries no vote, turnout or result fields",
  withMotion("PUBLISHED"),
  async ({ page, world }) => {
    const id = world.motions.m.id;
    await signIn(page, email("owner"));
    await open(page, `/motions/${id}`);
    await expect(page.getByRole("heading", { name: "Paint the stairwell" })).toBeVisible();
    await expect(page.getByText(PUBLISHED_NOTICE)).toBeVisible();
    await expect(page.getByText("Participation")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Result" })).toHaveCount(0);
    const read = await page.request.get(`/api/motions/${id}`);
    expect(read.status(), "GET /api/motions/:id").toBe(200);
    const keys = Object.keys((await read.json()) as object).join(",");
    expect(keys).not.toMatch(/tally|turnout|participation|decision|result|ballot/i);
  },
);

caseTest(
  "5.4",
  "voting opens once Core confirms OPEN with the roster frozen",
  {
    ...building,
    motions: {
      m: { organization: "org", admin: "admin", title: "Opened by Core", state: "OPENING", closesInSeconds: 120 },
    },
  },
  async ({ page, world }) => {
    await signIn(page, email("owner"));
    await open(page, `/motions/${world.motions.m.id}`);
    // The page reads the motion on load; reload until Core's routine has opened it.
    await expect(async () => {
      await page.reload();
      await expect(page.getByText("Open", { exact: true })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 60_000, intervals: [2_000] });
    await expect(page.getByText("Cast your ballot")).toBeVisible();
    await expect(page.getByLabel("Unit 1A")).toBeVisible();
  },
);

notInScope(
  "5.5",
  "the vote type decides who votes for a unit",
  "needs owner and tenant fixtures per vote type; on the list for Core's own tests",
);

notInScope(
  "5.6",
  "the admin cancels a published or open motion",
  "admin cancellation is out of the evaluation (RFC, Evaluation scope, #422); Core has no cancel route (#415)",
);

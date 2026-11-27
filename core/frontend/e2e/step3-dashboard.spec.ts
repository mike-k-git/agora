// Step 3 — the admin's dashboard (epic #187). Level C check of case 3.9 in
// tests/CASES.md: the estate card counts what the fixtures wrote.
import { expect, type Page } from "@playwright/test";

import { caseTest, email, open, signIn } from "./support";

const estate = {
  users: {
    admin: { email: email("admin") },
    owner: { email: email("owner") },
    tenant: { email: email("tenant") },
    neighbour: { email: email("neighbour") },
  },
  organizations: {
    org: { name: "E2E Residences", admins: ["admin"], units: { "1A": {}, "2B": {}, "3C": {} } },
  },
  memberships: [
    { user: "owner", organization: "org", unit: "1A", type: "OWNER" },
    { user: "tenant", organization: "org", unit: "1A", type: "TENANT" },
    { user: "neighbour", organization: "org", unit: "2B", type: "OWNER" },
  ],
  invites: {
    pending: { organization: "org", unit: "3C", email: email("newcomer"), role: "OWNER" },
  },
};

/** The estate section: the header and the navigation also name the building and "Units". */
const estateSection = (page: Page) =>
  page.locator("#main section").filter({ has: page.getByRole("heading", { name: "Your buildings" }) });

/** The number on the tile labelled `label` (dashboard-screen.tsx, StatTile). */
const tile = (page: Page, label: string) =>
  estateSection(page).getByText(label, { exact: true }).locator("xpath=following-sibling::p[1]");

caseTest(
  "3.9",
  "the admin's dashboard counts the building's units, residents and pending invites",
  estate,
  async ({ page }) => {
    await signIn(page, email("admin"));
    await open(page, "/dashboard");
    await expect(estateSection(page).getByText("E2E Residences", { exact: true })).toBeVisible();
    for (const [label, value] of [
      ["Units", "3"],
      ["Occupied", "2"],
      ["Vacant", "1"],
      ["Residents", "3"],
      ["Owners", "2"],
      ["Tenants", "1"],
    ]) {
      await expect(tile(page, label), label).toHaveText(value);
    }
    await expect(estateSection(page).getByText("1 invitation(s) waiting to be accepted.")).toBeVisible();
  },
);

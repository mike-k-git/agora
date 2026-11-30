// Step 3 — Invitee joins a unit (epic #187). Level C checks of cases 3.x in
// tests/CASES.md. The invites are written by the fixtures, so each check starts
// from the claim link alone; the link is `/join#invite=<token>` (lib/invites.ts):
// the form copies the token into its field and takes it out of the address.
import { expect, type Page } from "@playwright/test";

import {
  caseTest,
  email,
  notInScope,
  open,
  press,
  signIn,
  type World,
} from "./support";

const ORGANISATION = "E2E Residences";

/** A unit row's `Owner:`/`Tenant:` line on /units. The space after the colon is
 * CSS (#417), so the page text may read `Owner:address`. */
const seat = (role: "Owner" | "Tenant", address: string) =>
  new RegExp(`${role}:\\s*${address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

const building = {
  users: {
    admin: { email: email("admin") },
    owner: { email: email("owner") },
    tenant: { email: email("tenant") },
    other: { email: email("other") },
  },
  organizations: {
    org: { name: ORGANISATION, admins: ["admin"], units: { "1A": {} } },
  },
  invites: {
    ownerInvite: {
      organization: "org",
      unit: "1A",
      email: email("owner"),
      role: "OWNER",
    },
    tenantInvite: {
      organization: "org",
      unit: "1A",
      email: email("tenant"),
      role: "TENANT",
    },
  },
};

/** Opens the claim link signed in as `address` and presses the button. */
async function claim(
  page: Page,
  world: World,
  invite: "ownerInvite" | "tenantInvite",
) {
  const token = world.invites[invite].claimToken;
  await open(page, `/join#invite=${encodeURIComponent(token)}`);
  await expect(page.getByLabel("Invitation code")).toHaveValue(token);
  await expect(page).not.toHaveURL(/#invite=/);
  await press(page.getByRole("button", { name: "Join the building" }));
}

caseTest(
  "3.1",
  "the invited owner claims the invite and becomes OWNER",
  building,
  async ({ page, world }) => {
    await signIn(page, world.users.owner.email);
    await claim(page, world, "ownerInvite");
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Unit 1A — owner")).toBeVisible();
  },
);

caseTest(
  "3.2",
  "the invited tenant claims the invite and becomes TENANT",
  building,
  async ({ page, world }) => {
    await signIn(page, world.users.tenant.email);
    await claim(page, world, "tenantInvite");
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Unit 1A — tenant")).toBeVisible();
  },
);

caseTest(
  "3.3",
  "a claimed invite cannot be claimed again",
  building,
  async ({ page, world }) => {
    await signIn(page, world.users.owner.email);
    await claim(page, world, "ownerInvite");
    await expect(page).toHaveURL(/\/dashboard/);
    await claim(page, world, "ownerInvite");
    await expect(page.locator("form").getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(/\/join/);
  },
);

// Core refuses the claim with the same 409 as a spent invite (#424), so the
// page cannot tell the two apart; the message names both causes (#426,
// lib/i18n/server-messages.ts). 3.4-B checks that the email is the reason.
caseTest(
  "3.4",
  "an account with another email cannot claim the invite",
  building,
  async ({ page, world }) => {
    await signIn(page, world.users.other.email);
    await claim(page, world, "ownerInvite");
    await expect(page.locator("form").getByRole("alert")).toContainText(
      "If it was sent to another email address, sign in with that address.",
    );
    await expect(page).not.toHaveURL(/\/dashboard/);
  },
);

const residents = {
  ...building,
  memberships: [
    { user: "owner", organization: "org", unit: "1A", type: "OWNER" },
    { user: "tenant", organization: "org", unit: "1A", type: "TENANT" },
  ],
  invites: {},
};

caseTest(
  "3.5",
  "a resident sees their role and unit, and no admin rights",
  residents,
  async ({ page, world }) => {
    await signIn(page, world.users.owner.email);
    await open(page, "/dashboard");
    await expect(page.getByText("Unit 1A — owner")).toBeVisible();
    // No admin pages in the navigation, and the admin pages themselves are refused
    await expect(
      page.getByRole("link", { name: "Organization settings" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Units", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Administrator", { exact: true })).toHaveCount(
      0,
    );
    await open(page, "/units");
    await expect(page).toHaveURL(/\/dashboard/);
  },
);

caseTest(
  "3.6",
  "the admin sees every member of the organisation",
  residents,
  async ({ page, world }) => {
    await signIn(page, world.users.admin.email);
    await open(page, "/units");
    await expect(
      page.getByText(seat("Owner", world.users.owner.email)),
    ).toBeVisible();
    await expect(
      page.getByText(seat("Tenant", world.users.tenant.email)),
    ).toBeVisible();
  },
);

// A neighbour in another unit of the same building: the member list would show
// their address.
const neighbours = {
  ...residents,
  organizations: {
    org: { ...building.organizations.org, units: { "1A": {}, "2B": {} } },
  },
  memberships: [
    ...residents.memberships,
    { user: "other", organization: "org", unit: "2B", type: "OWNER" },
  ],
};

caseTest(
  "3.7",
  "a resident cannot read the member list or change units",
  neighbours,
  async ({ page, world }) => {
    await signIn(page, world.users.owner.email);
    // The unit pages belong to the admin view: the resident lands on their own
    // dashboard instead, and the neighbour's address is nowhere on it.
    await open(page, `/units/${world.organizations.org.units["1A"]}`);
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Unit 1A — owner")).toBeVisible();
    await expect(page.getByText(world.users.other.email)).toHaveCount(0);
    // Asked directly, the frontend's server refuses the list and a new unit.
    const list = await page.request.get("/api/units");
    expect(list.status(), "GET /api/units").toBe(403);
    const add = await page.request.post("/api/units", {
      headers: { origin: new URL(page.url()).origin },
      data: { orgId: world.organizations.org.id, number: "3C" },
    });
    expect(add.status(), "POST /api/units").toBe(403);
  },
);

caseTest(
  "3.8",
  "the invite list shows each invite's status, pending then claimed",
  building,
  async ({ page, world, another }) => {
    await signIn(page, world.users.admin.email);
    const unit = `/units/${world.organizations.org.units["1A"]}`;
    await open(page, unit);
    await expect(
      page.getByText(`${world.users.owner.email} — waiting to accept`),
    ).toBeVisible();

    const invitee = await another();
    await signIn(invitee, world.users.owner.email);
    await claim(invitee, world, "ownerInvite");
    await expect(invitee).toHaveURL(/\/dashboard/);

    await open(page, unit);
    // The claimed invite is now the unit's owner (the summary's Owner value);
    // checked first, so the absence below is read on the rendered unit page.
    await expect(
      page.getByRole("definition").filter({ hasText: world.users.owner.email }),
    ).toBeVisible();
    await expect(
      page.getByText(`${world.users.owner.email} — waiting to accept`),
    ).toHaveCount(0);
    await open(page, "/units");
    await expect(
      page.getByText(seat("Owner", world.users.owner.email)),
    ).toBeVisible();
  },
);

// A resident of one building with an invite to a second one. `/welcome` takes a
// code only from an account with no building, so a member reaches `/join` from
// Settings (#412 put the entry in the account menu, #417 moved it there). The
// invite is for the member's own address, so the claim is allowed with or
// without Core checking the email (#424).
const SECOND = "E2E Second House";
const secondBuilding = {
  users: building.users,
  organizations: {
    org: building.organizations.org,
    second: { name: SECOND, admins: ["admin"], units: { "2B": {} } },
  },
  memberships: [
    { user: "owner", organization: "org", unit: "1A", type: "OWNER" },
  ],
  invites: {
    secondInvite: {
      organization: "second",
      unit: "2B",
      email: email("owner"),
      role: "OWNER",
    },
  },
};

caseTest(
  "3.10",
  "a member joins a second building with a code from Settings",
  secondBuilding,
  async ({ page, world }) => {
    await signIn(page, world.users.owner.email);
    await open(page, "/dashboard");
    await expect(page.getByText("Unit 1A — owner")).toBeVisible();
    // One building: no switcher yet, so its appearance below is the claim's work.
    const switcher = page.getByRole("button", { name: "Switch building" });
    await expect(switcher).toHaveCount(0);

    await open(page, "/settings");
    // A Base UI Button around a Link: the entry reads as a button, not a link.
    await page.getByRole("button", { name: "Enter a code" }).click();
    await expect(page).toHaveURL(/\/join$/);
    const token = world.invites.secondInvite.claimToken;
    await page.getByLabel("Invitation code").fill(token);
    await press(page.getByRole("button", { name: "Join the building" }));
    await expect(page).toHaveURL(/\/dashboard/);

    await expect(switcher).toBeVisible();
    await switcher.click();
    await expect(page.getByRole("menuitem", { name: SECOND })).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: ORGANISATION }),
    ).toBeVisible();
  },
);

notInScope(
  "3.11",
  "an invite in capitals is claimed by the lowercase account",
  "Core compares the two addresses; a page shows only the claim's outcome, as in 3.1; checked at level B (3.11-B)",
);

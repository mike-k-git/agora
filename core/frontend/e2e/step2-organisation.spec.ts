// Step 2 — Organisation requested and approved; units and invites (epic #186).
// Level C checks of cases 2.x in tests/CASES.md. The superuser's review has no
// screen (docs/OPERATIONS.md), so approving or rejecting is an API call inside the
// test; everything the requester or the admin sees goes through the real pages.
import { expect, type Page } from "@playwright/test";

import {
  asSuperuser,
  caseTest,
  email,
  notInScope,
  open,
  press,
  signIn,
  type World,
} from "./support";

const ORGANISATION = "E2E Residences";

const requester = { users: { requester: { email: email("requester") } } };

const organisation = {
  users: { admin: { email: email("admin") } },
  organizations: {
    org: { name: ORGANISATION, admins: ["admin"], units: { "1A": {} } },
  },
};

caseTest(
  "2.1",
  "a signed-in person requests an organisation",
  requester,
  async ({ page, world }) => {
    await signIn(page, world.users.requester.email);
    await open(page, "/welcome");
    await page.getByLabel("Building name").fill(ORGANISATION);
    await press(page.getByRole("button", { name: "Request a building" }));
    await expect(page.getByText(ORGANISATION)).toBeVisible();
    await expect(page.getByText("Not active yet")).toBeVisible();
  },
);

notInScope(
  "2.2",
  "someone who is not the superuser cannot review a request",
  "the review has no screen, so a person has nothing to press (docs/OPERATIONS.md); checked at level B (2.2-B)",
);

// The requester asks through the real form. Core has no route that returns an
// account's own requests (only the superuser's list), so the page can show the
// request only until a reload (organization-requests.tsx); the review below finds
// the request id in that superuser list.
async function requestThroughTheForm(
  page: Page,
  world: World,
): Promise<string> {
  await signIn(page, world.users.requester.email);
  await open(page, "/welcome");
  await page.getByLabel("Building name").fill(ORGANISATION);
  await press(page.getByRole("button", { name: "Request a building" }));
  await expect(page.getByText("Not active yet")).toBeVisible();
  const list = (await asSuperuser(
    page,
    world,
    "GET",
    "/organization-requests",
  )) as { id: string; organizationName: string }[];
  const found = list.find((item) => item.organizationName === ORGANISATION);
  expect(found, "the superuser's list shows the request").toBeTruthy();
  return (found as { id: string }).id;
}

caseTest(
  "2.3",
  "the approved requester becomes the organisation's admin",
  requester,
  async ({ page, world }) => {
    const id = await requestThroughTheForm(page, world);
    await asSuperuser(page, world, "PATCH", `/organization-requests/${id}`, {
      status: "APPROVED",
    });
    // The session was issued before the approval: signing in again picks it up.
    await page.context().clearCookies();
    await signIn(page, world.users.requester.email);
    await open(page, "/dashboard");
    await expect(page.getByText(ORGANISATION).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Organization settings" }),
    ).toBeVisible();
  },
);

// Covers "no organisation is created". The reason is not shown to the requester:
// no Core route returns it to them (see above), so it is not asserted here.
caseTest(
  "2.4",
  "a rejected request creates no organisation",
  requester,
  async ({ page, world }) => {
    const id = await requestThroughTheForm(page, world);
    await asSuperuser(page, world, "PATCH", `/organization-requests/${id}`, {
      status: "REJECTED",
      rejectionReason: "Not a residential building",
    });
    await page.context().clearCookies();
    await signIn(page, world.users.requester.email);
    await open(page, "/dashboard");
    await expect(page).toHaveURL(/\/welcome/);
    await expect(page.getByText("Waiting for a building")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Organization settings" }),
    ).toHaveCount(0);
  },
);

async function addUnit(page: Page, number: string) {
  await press(page.getByRole("button", { name: "Add unit" }).first());
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Number").fill(number);
  await press(dialog.getByRole("button", { name: "Add unit" }));
  return dialog;
}

caseTest(
  "2.5",
  "the admin adds units; a unit number is unique",
  organisation,
  async ({ page, world }) => {
    await signIn(page, world.users.admin.email);
    await open(page, "/units");
    await addUnit(page, "2B");
    await expect(page.getByRole("link", { name: /^2B/ })).toBeVisible();
    // The same number again is refused and the dialog stays open with the reason.
    await press(page.getByRole("button", { name: "Add unit" }).first());
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Number").fill("2B");
    await press(dialog.getByRole("button", { name: "Add unit" }));
    await expect(dialog.getByRole("alert")).toBeVisible();
    await press(dialog.getByRole("button", { name: "Cancel" }));
    await expect(page.getByRole("link", { name: /^2B/ })).toHaveCount(1);
  },
);

// The token rides in the fragment since #368 (lib/invites.ts).
const INVITE_LINK = /\/join#invite=[\w%-]+/;

async function invite(
  page: Page,
  role: "owner" | "tenant",
  address: string,
): Promise<string> {
  await press(
    page.getByRole("button", {
      name: role === "owner" ? "Invite owner" : "Invite tenant",
    }),
  );
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(address);
  await press(dialog.getByRole("button", { name: "Create invitation" }));
  await expect(dialog.getByText("Invitation created")).toBeVisible();
  const link = (await dialog.innerText()).match(INVITE_LINK)?.[0];
  expect(link, "the dialog shows the one-time link").toBeTruthy();
  await press(dialog.getByRole("button", { name: "Done" }));
  return link as string;
}

const withInvitees = {
  ...organisation,
  users: {
    ...organisation.users,
    owner: { email: email("owner") },
    tenant: { email: email("tenant") },
  },
};

caseTest(
  "2.6",
  "the admin invites an owner and a tenant; each invite is pending with a link",
  withInvitees,
  async ({ page, world }) => {
    await signIn(page, world.users.admin.email);
    await open(page, `/units/${world.organizations.org.units["1A"]}`);
    const ownerLink = await invite(page, "owner", world.users.owner.email);
    const tenantLink = await invite(page, "tenant", world.users.tenant.email);
    expect(ownerLink).not.toBe(tenantLink);
    await expect(
      page.getByText(`${world.users.owner.email} — waiting to accept`),
    ).toBeVisible();
    await expect(
      page.getByText(`${world.users.tenant.email} — waiting to accept`),
    ).toBeVisible();
  },
);

caseTest(
  "2.7",
  "a withdrawn invite cannot be claimed",
  withInvitees,
  async ({ page, world, another }) => {
    await signIn(page, world.users.admin.email);
    await open(page, `/units/${world.organizations.org.units["1A"]}`);
    const link = await invite(page, "owner", world.users.owner.email);
    await press(page.getByRole("button", { name: "Withdraw" }));
    await expect(
      page.getByText(`${world.users.owner.email} — waiting to accept`),
    ).toHaveCount(0);

    const invitee = await another();
    await signIn(invitee, world.users.owner.email);
    await open(invitee, link);
    await press(invitee.getByRole("button", { name: "Join the building" }));
    await expect(invitee.locator("form").getByRole("alert")).toBeVisible();
    await expect(invitee).toHaveURL(/\/join/);
  },
);

caseTest(
  "2.8",
  "someone outside the organisation finds it missing",
  {
    ...organisation,
    users: { ...organisation.users, outsider: { email: email("outsider") } },
    organizations: {
      ...organisation.organizations,
      other: {
        name: "Other Residences",
        admins: ["outsider"],
        units: { "9Z": {} },
      },
    },
  },
  async ({ page, world }) => {
    await signIn(page, world.users.outsider.email);
    await open(page, `/units/${world.organizations.org.units["1A"]}`);
    await expect(page.getByText("Unit not found.")).toBeVisible();
    await expect(page.getByText("Unit 1A")).toHaveCount(0);
  },
);

notInScope(
  "2.9",
  "the superuser lists requests with their status",
  "the superuser's list has no screen (docs/OPERATIONS.md); checked at level B (2.9-B)",
);

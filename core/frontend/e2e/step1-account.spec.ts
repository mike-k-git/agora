// Step 1 — Accounts (epic #185). Level C checks of cases 1.x in tests/CASES.md:
// the real pages and the BFF. Each starts from an empty database plus the
// records it names. Wording of the rules lives in tests/CASES.md only.
import { expect, type Page, type Request } from "@playwright/test";

import {
  PASSWORD,
  caseTest,
  email,
  notInScope,
  open,
  press,
  signIn,
} from "./support";

const user = { users: { user: { email: email("user") } } };

async function register(page: Page, address: string, password: string) {
  await open(page, "/register");
  await page.getByLabel("Email").fill(address);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Repeat password").fill(password);
  await page.getByRole("checkbox").check();
  await press(page.getByRole("button", { name: "Create account" }));
}

// The browser cannot show what Core stored, so 1.1 reads it back through the
// page that prints it: register with capitals, sign in with the lower-cased
// address, and the welcome page names the account by the stored address.
caseTest(
  "1.1",
  "registering creates an account (email stored lower-cased)",
  {},
  async ({ page }) => {
    await register(page, email("New").toUpperCase(), PASSWORD);
    await expect(page.getByText("Account created")).toBeVisible();
    await signIn(page, email("new"));
    await expect(page.getByText(email("new"), { exact: true })).toBeVisible();
  },
);

caseTest(
  "1.2",
  "an email already registered cannot register again",
  user,
  async ({ page, world }) => {
    await register(page, world.users.user.email, PASSWORD);
    // Scoped to the form: Next adds its own role="alert" route announcer
    await expect(page.locator("form").getByRole("alert")).toBeVisible();
    await expect(page.getByText("Account created")).toHaveCount(0);
  },
);

caseTest(
  "1.3",
  "a password under 8 characters is refused",
  {},
  async ({ page }) => {
    await register(page, email("short"), "1234567");
    await expect(page.getByText("Use at least 8 characters.")).toBeVisible();
    await expect(page.getByText("Account created")).toHaveCount(0);
  },
);

// Covers the session: the form signs the person in. The token bundle itself
// (15 minutes, no-store) is not visible to a page; 1.4-B checks it.
caseTest(
  "1.4",
  "signing in through the form opens a session",
  user,
  async ({ page, world }) => {
    await signIn(page, world.users.user.email);
    await expect(
      page.getByRole("heading", { name: "You're signed in" }),
    ).toBeVisible();
  },
);

async function failedSignIn(
  page: Page,
  address: string,
  password: string,
): Promise<string> {
  await open(page, "/login");
  await page.getByLabel("Email").fill(address);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await press(page.getByRole("button", { name: "Sign in", exact: true }));
  const alert = page.locator("form").getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  return (await alert.innerText()).trim();
}

caseTest(
  "1.5",
  "a wrong password and an unknown email get the same answer",
  user,
  async ({ page, world }) => {
    const wrong = await failedSignIn(
      page,
      world.users.user.email,
      "not-the-password",
    );
    const unknown = await failedSignIn(page, email("nobody"), PASSWORD);
    expect(wrong).not.toBe("");
    expect(unknown).toBe(wrong);
  },
);

caseTest(
  "1.6",
  "the signed-in account is shown, with no organisation",
  user,
  async ({ page, world }) => {
    await signIn(page, world.users.user.email);
    await open(page, "/welcome");
    await expect(
      page.getByText(world.users.user.email, { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Waiting for a building")).toBeVisible();
  },
);

notInScope(
  "1.7",
  "refreshing rotates the credential",
  "the refresh credential is not visible to a page; checked at level B (1.7-B)",
);

caseTest(
  "1.8",
  "signing out ends the session",
  user,
  async ({ page, world }) => {
    await signIn(page, world.users.user.email);
    await open(page, "/welcome");
    // A Sign out queued behind a held action is lost (support.ts, press).
    await press(page.getByRole("button", { name: "Sign out" }), {
      afterActions: true,
    });
    await expect(page).toHaveURL(/\/login/);
    await open(page, "/welcome");
    await expect(page).toHaveURL(/\/login/);
  },
);

// /settings needs a building: an account without one is sent to /welcome.
const resident = {
  users: { user: { email: email("user") } },
  organizations: { org: { name: "E2E Building", units: { "1A": {} } } },
  memberships: [
    { user: "user", organization: "org", unit: "1A", type: "OWNER" },
  ],
};

caseTest(
  "1.9",
  "the profile can be read and changed",
  resident,
  async ({ page, world }) => {
    await signIn(page, world.users.user.email);
    // The page's opening session refresh (a Server Action) must answer before
    // the save: answering after it, it clears the page's data and the form
    // remounts without its "Profile updated." message. The page may drop the
    // call once its answer is in (navigation after the refresh): that counts as
    // done too, and Playwright's finished() never settles then (26/11).
    const settled = new Set<Request>();
    page.on("requestfinished", (request) => settled.add(request));
    page.on("requestfailed", (request) => settled.add(request));
    const opening = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/settings" &&
        "next-action" in response.request().headers(),
    );
    await open(page, "/settings");
    const openingCall = (await opening).request();
    await expect.poll(() => settled.has(openingCall)).toBe(true);
    await expect(page.getByLabel("Email")).toHaveValue(world.users.user.email);
    await page.getByLabel("First name").fill("Ada");
    await page.getByLabel("Last name").fill("Resident");
    await press(page.getByRole("button", { name: "Save changes" }));
    await expect(page.getByText("Profile updated.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("First name")).toHaveValue("Ada");
    await expect(page.getByLabel("Last name")).toHaveValue("Resident");
  },
);

caseTest(
  "1.10",
  "the Privacy Policy and Terms of Service pages exist",
  {},
  async ({ page }) => {
    for (const path of ["/privacy", "/terms"]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  },
);

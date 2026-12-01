// Steps 6–9 — cast, close, results, receipt check, past motions (epics
// #191–#194). Level C checks of cases 6.x–9.x in tests/CASES.md.
//
// One real vote on Core's voting routine and the chain (Anvil): the first test
// has the fixtures insert four motions whose 30-minute windows end WINDOW_S
// seconds later (state OPENING, as `make seed` does); the routine opens them
// within seconds, the tests vote while they are open, then wait for the routine
// to close, seal and verify them. So the tests share those records and run in
// order (SAME_WORLD); a failure skips the rest.
//
//   pass    unit 1A votes YES                    → Passed (CLOSED_YES)
//   fail    unit 1A votes YES, then NO           → Rejected (CLOSED_NO): latest wins
//   quorum  unit 1A votes YES, then withdraws    → No quorum (CANCELLED_NO_QUORUM)
//   empty   quorum 0, nobody votes               → Rejected (CLOSED_NO): no YES or NO weight
//
// A fifth motion, `later`, is published with a window a week ahead: never OPEN
// during the run (6.5, before OPEN).
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { caseTest, email, notInScope, open, press, SAME_WORLD, signIn, type World } from "./support";

test.describe.configure({ mode: "serial" });

// Time left in each window when the fixtures insert it; the votes of 6.1–6.6
// must land inside it. Measured 27/11 on the e2e stack (Linux, WSL2): they took
// 20–27 s in five runs; twice the longest, rounded up to a whole minute.
// Measured with three such motions; runs with four passed on 28/11 and 30/11.
const WINDOW_S = 60;
// After the window: the routine closed, sealed and verified within 2–5 s in the
// same measurement. A ceiling, not a wait: the checks poll and stop as soon as
// the result shows, so only a failing run pays it.
const AFTER_CLOSE_MS = 120_000;

const ORGANISATION = "E2E Residences";

const opening = (title: string) => ({
  organization: "org",
  admin: "admin",
  title,
  state: "OPENING",
  closesInSeconds: WINDOW_S,
});

const vote = {
  users: {
    admin: { email: email("admin") },
    owner: { email: email("owner") },
  },
  organizations: {
    org: { name: ORGANISATION, admins: ["admin"], units: { "1A": {} } },
  },
  memberships: [{ user: "owner", organization: "org", unit: "1A", type: "OWNER" }],
  motions: {
    pass: opening("Bike racks in the courtyard"),
    fail: opening("Paint the hall orange"),
    quorum: opening("Move the bins"),
    empty: { ...opening("Repaint the bike shed"), quorum: "0.0000" },
    later: { organization: "org", admin: "admin", title: "Plant a hedge", state: "PUBLISHED" },
  },
};

const TITLES = {
  pass: "Bike racks in the courtyard",
  fail: "Paint the hall orange",
  quorum: "Move the bins",
  empty: "Repaint the bike shed",
};

/** Reloads the motion's page until its status badge reads `label`. */
async function waitForStatus(page: Page, motionId: string, label: string, timeout: number) {
  await open(page, `/motions/${motionId}`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout, intervals: [2_000] });
}

async function cast(page: Page, choice: "Yes" | "No") {
  await page.getByLabel("Unit 1A").check();
  await press(page.getByRole("button", { name: choice, exact: true }));
  await expect(page.getByText(`The ballot for unit 1A is recorded: ${choice}.`)).toBeVisible();
}

/** Waits until every window has ended, then until `motion` shows `label`. */
async function waitForClose(page: Page, world: World, motion: keyof typeof TITLES, label: string) {
  const closesAt = Date.parse(world.motions[motion].closesAt);
  const left = closesAt - Date.now();
  if (left > 0) await page.waitForTimeout(left);
  await waitForStatus(page, world.motions[motion].id, label, AFTER_CLOSE_MS);
}

/**
 * Sends a ballot the way the page does, past the browser's checks: a ballot pass
 * first (the BFF refuses a cast without one, 428, before anything reaches Core),
 * then the cast. Returns the cast's answer.
 */
async function castByRequest(page: Page, motionId: string, unitId: string) {
  const headers = { origin: new URL(page.url()).origin };
  const pass = await page.request.post(`/api/motions/${motionId}/ballots/pass`, { headers });
  expect(pass.status(), "POST /api/motions/:id/ballots/pass").toBe(200);
  return page.request.post(`/api/motions/${motionId}/ballots`, {
    headers,
    data: { unitId, choice: "yes" },
  });
}

/** Core's refusal, in the BFF's words (`ballots.failure` in i18n/en.ts). */
const NOT_OPEN = "Voting is not open for this motion.";
const NO_ACCESS =
  "This account cannot vote for that unit on this motion. In a tenant vote, a unit with a tenant is voted for by the tenant; its owner votes only for a unit without one.";

let receipt = "";

caseTest(
  "6.1",
  "a resident with authority for a unit casts YES and gets a receipt code",
  vote,
  async ({ page, world }) => {
    test.setTimeout(WINDOW_S * 1_000);
    await signIn(page, email("owner"));
    await waitForStatus(page, world.motions.pass.id, "Open", 60_000);
    await cast(page, "Yes");
    await expect(page.getByText("Confirmation code:")).toBeVisible();
  },
);

caseTest(
  "6.2",
  "casting again replaces the unit's earlier choice",
  SAME_WORLD,
  async ({ page, world }) => {
    await signIn(page, email("owner"));
    await waitForStatus(page, world.motions.fail.id, "Open", 30_000);
    await cast(page, "Yes");
    await cast(page, "No");
    // Which one counts shows after the seal: 7.1 reads Rejected.
  },
);

caseTest(
  "6.3",
  "a unit withdraws its ballot; a withdrawn unit counts toward neither quorum nor tally",
  SAME_WORLD,
  async ({ page, world }) => {
    await signIn(page, email("owner"));
    await waitForStatus(page, world.motions.quorum.id, "Open", 30_000);
    await cast(page, "Yes");
    await press(page.getByRole("button", { name: "Withdraw this unit's ballot" }));
    await expect(page.getByText("The ballot for unit 1A is withdrawn.")).toBeVisible();
    // Withdrawn and cast again, on the motion meant to pass: still counts (7.1).
    await open(page, `/motions/${world.motions.pass.id}`);
    await page.getByLabel("Unit 1A").check();
    await press(page.getByRole("button", { name: "Withdraw this unit's ballot" }));
    await expect(page.getByText("The ballot for unit 1A is withdrawn.")).toBeVisible();
    await cast(page, "Yes");
  },
);

caseTest(
  "6.6",
  "while the motion is open nobody, the admin included, sees a tally or turnout",
  SAME_WORLD,
  async ({ page, world, another }) => {
    await signIn(page, email("admin"));
    await open(page, `/motions/${world.motions.pass.id}`);
    await expect(page.getByText("Open", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Ballots are cast from the resident view/)).toBeVisible();
    for (const text of ["Participation", "Yes (weight)", "No (weight)", "Live ballots", "Quorum met"]) {
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    }
    const result = await page.request.get(`/api/motions/${world.motions.pass.id}/result`);
    expect(result.status(), "GET /api/motions/:id/result while open, as the admin").toBe(409);

    const owner = await another();
    await signIn(owner, email("owner"));
    await open(owner, `/motions/${world.motions.pass.id}`);
    await expect(owner.getByText("Cast your ballot")).toBeVisible();
    for (const text of ["Participation", "Yes (weight)", "No (weight)", "Live ballots", "Quorum met"]) {
      await expect(owner.getByText(text, { exact: true })).toHaveCount(0);
    }
    const own = await owner.request.get(`/api/motions/${world.motions.pass.id}/result`);
    expect(own.status(), "GET /api/motions/:id/result while open, as the owner").toBe(409);
  },
);

notInScope("6.4", "a ballot for a unit without frozen authority is refused", "no screen offers another unit; level A/B");
notInScope("6.7", "membership changes after OPEN change neither eligibility nor weight", "needs a frozen-unit receipt; on the list for Core's own tests");

caseTest(
  "6.5",
  "no ballot is accepted before OPEN or at or after the close time",
  SAME_WORLD,
  async ({ page, world }) => {
    test.setTimeout(WINDOW_S * 1_000 + AFTER_CLOSE_MS + 30_000);
    const unit = world.organizations.org.units["1A"];
    await signIn(page, email("owner"));

    // Before OPEN: published, window a week ahead. Core has frozen no rights
    // yet, so it refuses the unit (403), not the motion.
    await open(page, `/motions/${world.motions.later.id}`);
    await expect(page.getByRole("heading", { name: "Plant a hedge" })).toBeVisible();
    await expect(page.getByText("Cast your ballot")).toHaveCount(0);
    const early = await castByRequest(page, world.motions.later.id, unit);
    expect(early.status(), "POST /api/motions/:id/ballots before OPEN").toBe(403);
    expect((await early.json()).detail).toBe(NO_ACCESS);

    // After the close: the ballot pass is still given, Core refuses the motion.
    await waitForClose(page, world, "pass", "Passed");
    await expect(page.getByText("Cast your ballot")).toHaveCount(0);
    const late = await castByRequest(page, world.motions.pass.id, unit);
    expect(late.status(), "POST /api/motions/:id/ballots after close").toBe(409);
    expect((await late.json()).detail).toBe(NOT_OPEN);
  },
);

caseTest(
  "7.1",
  "at close the motion is sealed: YES passes, the replaced NO rejects",
  SAME_WORLD,
  async ({ page, world }) => {
    test.setTimeout(AFTER_CLOSE_MS + 30_000);
    await signIn(page, email("owner"));
    await waitForClose(page, world, "pass", "Passed");
    await waitForClose(page, world, "fail", "Rejected");
  },
);

caseTest(
  "7.1",
  "with quorum 0 and no ballot at all the motion is rejected, not passed",
  SAME_WORLD,
  async ({ page, world }) => {
    test.setTimeout(AFTER_CLOSE_MS + 30_000);
    await signIn(page, email("owner"));
    await waitForClose(page, world, "empty", "Rejected");
    await expect(page.getByText("Quorum met", { exact: true })).toBeVisible();
  },
);

caseTest(
  "7.2",
  "participation below the quorum gives No quorum",
  SAME_WORLD,
  async ({ page, world }) => {
    test.setTimeout(AFTER_CLOSE_MS + 30_000);
    await signIn(page, email("owner"));
    await waitForClose(page, world, "quorum", "No quorum");
  },
);

caseTest(
  "7.3",
  "after the seal every member sees the result",
  SAME_WORLD,
  async ({ page, world }) => {
    await signIn(page, email("owner"));
    await open(page, `/motions/${world.motions.pass.id}`);
    await expect(page.getByRole("heading", { name: "Result" })).toBeVisible();
    await expect(page.getByText("Quorum met", { exact: true })).toBeVisible();
    for (const row of [
      "Yes (weight)",
      "No (weight)",
      "Passing threshold",
      "Quorum threshold (units)",
      "Eligible units",
      "Live ballots",
    ]) {
      await expect(page.getByText(row, { exact: true })).toBeVisible();
    }
  },
);

caseTest(
  "7.4",
  "a unit's receipt is readable by the account with authority for it, not by the admin",
  SAME_WORLD,
  async ({ page, world, another }) => {
    await signIn(page, email("owner"));
    await open(page, `/motions/${world.motions.pass.id}`);
    await expect(page.getByRole("heading", { name: "Your receipts" })).toBeVisible();
    const downloading = page.waitForEvent("download");
    await press(page.getByRole("button", { name: "Download receipt" }));
    const file = await (await downloading).path();
    receipt = readFileSync(file, "utf8");
    expect(JSON.parse(receipt)).toBeTruthy();

    const admin = await another();
    await signIn(admin, email("admin"));
    // The receipts load on their own after the result: wait for that answer
    // before checking they are absent, or the check passes too early.
    const units = admin.waitForResponse((reply) => reply.url().endsWith("/receipt-units"));
    await open(admin, `/motions/${world.motions.pass.id}`);
    await expect(admin.getByRole("heading", { name: "Result" })).toBeVisible();
    await units;
    await expect(admin.getByRole("heading", { name: "Your receipts" })).toHaveCount(0);
    const read = await admin.request.get(
      `/api/motions/${world.motions.pass.id}/receipt/${world.organizations.org.units["1A"]}`,
    );
    expect(read.status(), "GET /api/motions/:id/receipt/:unitId as the admin").toBe(403);
  },
);

notInScope("7.5", "no screen shows another unit's ballot or whether it voted", "needs two units voting; on the list for Core's own tests");

/** Pastes `text` into /verify and presses Check. */
async function checkReceipt(page: Page, text: string) {
  await open(page, "/verify");
  await page.getByLabel("Paste the receipt").fill(text);
  await press(page.getByRole("button", { name: "Check", exact: true }));
}

caseTest(
  "8.1",
  "the public /verify page reports a downloaded receipt counted",
  SAME_WORLD,
  async ({ page }) => {
    expect(receipt, "7.4 downloaded no receipt").not.toBe("");
    await checkReceipt(page, receipt);
    await expect(page.getByText("Counted", { exact: true })).toBeVisible();
  },
);

caseTest(
  "8.2",
  "a receipt whose ballot no longer matches the sealed decision is reported not counted",
  SAME_WORLD,
  async ({ page }) => {
    expect(receipt, "7.4 downloaded no receipt").not.toBe("");
    // The ballot's salt, one character changed: the leaf no longer rebuilds the root.
    const changed = receipt.replace(/("salt"\s*:\s*"[0-9a-fx]*?)([0-9a-f])"/i, (_, head: string, last: string) =>
      `${head}${last === "0" ? "1" : "0"}"`,
    );
    expect(changed, "the receipt has no salt field to change").not.toBe(receipt);
    await checkReceipt(page, changed);
    await expect(page.getByText("Not counted", { exact: true })).toBeVisible();
  },
);

caseTest(
  "8.2",
  "a receipt naming another chain is reported as unable to verify, not counted",
  SAME_WORLD,
  async ({ page }) => {
    expect(receipt, "7.4 downloaded no receipt").not.toBe("");
    const other = receipt.replace(/("chain_id"\s*:\s*)(\d+)/, (_, head: string, id: string) => `${head}${Number(id) + 1}`);
    expect(other, "the receipt has no chain_id field to change").not.toBe(receipt);
    await checkReceipt(page, other);
    await expect(page.getByText("Unable to verify", { exact: true })).toBeVisible();
    await expect(page.getByText("This page does not know the blockchain contract that the receipt names.")).toBeVisible();
    await expect(page.getByText("Counted", { exact: true })).toHaveCount(0);
  },
);

caseTest(
  "9.1",
  "a closed or cancelled motion is listed under past motions with its outcome",
  SAME_WORLD,
  async ({ page }) => {
    await signIn(page, email("owner"));
    await open(page, "/motions");
    await press(page.getByRole("tab", { name: "Past" }));
    for (const [title, outcome] of [
      [TITLES.pass, "Passed"],
      [TITLES.fail, "Rejected"],
      [TITLES.quorum, "No quorum"],
    ]) {
      const row = page.getByRole("link").filter({ hasText: title });
      await expect(row).toBeVisible();
      await expect(row.getByText(outcome, { exact: true })).toBeVisible();
    }
  },
);

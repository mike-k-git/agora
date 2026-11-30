// Helpers for the level C flow tests: the same stack settings, fixtures and case
// catalogue as level B (tests/e2e/lib.mjs), driven through a browser.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";

import { redact } from "./redact";

const stateFile =
  process.env.E2E_STATE ??
  join(
    process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
    "agora-e2e",
    "stack.env",
  );

function loadState(): Record<string, string | undefined> {
  const values: Record<string, string> = {};
  for (const line of readFileSync(stateFile, "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return { ...values, ...process.env };
}

const config = loadState();
const FIXTURES = config.E2E_FIXTURES;
if (!FIXTURES || !config.E2E_BASE_URL) {
  throw new Error(
    "E2E_BASE_URL or E2E_FIXTURES is not set; run the tests through: sh tests/e2e/run.sh",
  );
}

// Same fake password the fixtures give every account (tests/e2e/fixtures/fixture.ts).
export const PASSWORD = "e2e-password-123";
export const email = (label: string) => `e2e-${label}@example.test`;

const FIXTURE_TIMEOUT_MS = 60_000;

// The case catalogue is the only place a rule's wording lives (tests/CASES.md).
const CASES_FILE = join(__dirname, "..", "..", "..", "tests", "CASES.md");
const knownCases = new Set(
  [...readFileSync(CASES_FILE, "utf8").matchAll(/^\| (\d+\.\d+) \|/gm)].map(
    (match) => match[1],
  ),
);

export interface World {
  superuser: { id: string; token: string };
  users: Record<string, { id: string; email: string; token: string }>;
  organizations: Record<string, { id: string; units: Record<string, string> }>;
  invites: Record<string, { id: string; claimToken: string }>;
  requests: Record<string, { id: string }>;
  /** closesAt: ISO time the voting window ends (tests/e2e/fixtures/fixture.ts). */
  motions: Record<string, { id: string; closesAt: string }>;
}

/** Resets Core's database and writes the records a test starts from. */
export function given(spec: object = {}): World {
  const run = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      FIXTURES as string,
      "sh",
      "/usr/local/bin/with-secrets.sh",
      "pnpm",
      "--silent",
      "exec",
      "tsx",
      "e2e/fixture.ts",
    ],
    {
      input: JSON.stringify(spec),
      encoding: "utf8",
      timeout: FIXTURE_TIMEOUT_MS,
    },
  );
  if (run.status !== 0) {
    const detail =
      (run.stderr || run.error?.message || "no output")
        .trim()
        .split("\n")
        .pop() ?? "";
    throw new Error(`setup failed: ${redact(detail).slice(0, 300)}`);
  }
  return JSON.parse(run.stdout) as World;
}

// nginx limits Server Action calls (POST with a Next-Action header) per client IP
// (infra/nginx/nginx.conf, #230): 30 queued then one per second for all actions
// together, and 9 queued then one per 6 s for each action. Pages make such calls
// on their own (session refresh, lists), not only the forms the tests fill in, so
// every browser session the tests open goes through this throttle, with margin.
// The counters live in a file next to the results, not in memory: Playwright
// starts a new worker after a failed test, and a fresh counter would let the next
// tests spend a budget nginx has already used up.
interface Gauge {
  excess: number;
  at: number;
}

const gaugeFile = process.env.E2E_RESULTS
  ? join(dirname(process.env.E2E_RESULTS), "throttle.json")
  : undefined;
const gauges = new Map<string, Gauge>();

function loadGauges(): void {
  if (!gaugeFile) return;
  try {
    const saved = JSON.parse(readFileSync(gaugeFile, "utf8")) as Record<
      string,
      Gauge
    >;
    gauges.clear();
    for (const [key, value] of Object.entries(saved)) gauges.set(key, value);
  } catch {
    // no file yet, or unreadable: start empty (a run that waited out the minute)
  }
}

function saveGauges(): void {
  if (gaugeFile)
    writeFileSync(gaugeFile, JSON.stringify(Object.fromEntries(gauges)));
}

// nginx's leaky bucket: each call adds 1, the level falls by one per everyMs.
// A call waits until its level would stay at or below `room` (below nginx's burst).
// A call the browser drops while it waits (the page navigated away) never reaches
// nginx, so it stops waiting and takes no slot from this bucket: false (26/11,
// 2.4 waited behind dropped calls). A slot an earlier bucket gave it stays spent.
async function take(
  key: string,
  everyMs: number,
  room: number,
  dropped: () => boolean,
): Promise<boolean> {
  for (;;) {
    if (dropped()) return false;
    loadGauges();
    const now = Date.now();
    const gauge = gauges.get(key) ?? { excess: 0, at: now };
    const level = Math.max(0, gauge.excess - (now - gauge.at) / everyMs);
    if (level + 1 <= room) {
      gauges.set(key, { excess: level + 1, at: now });
      saveGauges();
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function takeAction(
  id: string,
  dropped: () => boolean,
): Promise<boolean> {
  return (
    (await take(`action:${id}`, 6_000, 7, dropped)) &&
    (await take("all", 1_000, 24, dropped))
  );
}

// Server Actions a browser session has started and not yet seen answered,
// whether waiting in the throttle or on the network, and when the last one
// started (see press, afterActions).
interface OpenActions {
  open: Set<Request>;
  lastStart: number;
}
const openActions = new WeakMap<BrowserContext, OpenActions>();

const isAction = (request: Request) =>
  request.method() === "POST" && "next-action" in request.headers();

async function throttleActions(context: BrowserContext): Promise<void> {
  const state: OpenActions = { open: new Set(), lastStart: 0 };
  openActions.set(context, state);
  const failed = new WeakSet<Request>();
  context.on("requestfailed", (request) => failed.add(request));
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (!isAction(request)) {
      await route.continue();
      return;
    }
    // Held only while the throttle has it: once it is handed to the network the
    // page's own queue is no longer waiting on us (a call the browser never
    // reports as finished must not hold the next click for good, 24/11).
    state.open.add(request);
    state.lastStart = Date.now();
    try {
      if (
        await takeAction(request.headers()["next-action"], () =>
          failed.has(request),
        )
      )
        await route.continue();
    } catch {
      // The page closed or navigated away while the throttle held the call.
    } finally {
      state.open.delete(request);
    }
  });
}

const describeOpen = (state: OpenActions) =>
  [...state.open]
    .map(
      (request) =>
        `${request.headers()["next-action"].slice(0, 7)} on ${new URL(request.frame().url() || request.url()).pathname}`,
    )
    .join(", ");

// A page starts its own actions in effects that run just after it hydrates, so
// "none open" counts only once no new one has started for this long.
const ACTIONS_QUIET_MS = 500;

/**
 * Clicks `target` once React has wired it up. A click before hydration does
 * nothing, or, on a form, makes the browser send it as a plain POST and reload
 * the page, so the form's own handler never runs (seen 17/11 on /login).
 * React marks each element it has hydrated with a `__reactProps$…` property.
 *
 * `afterActions`: also wait until the throttle holds no Server Action of this
 * session. The browser sends a page's Server Actions one at a time, and a click
 * whose action queues behind one the throttle holds can be lost: Sign out stayed
 * disabled and never signed out (seen 17/11 behind a held
 * listOrganizationRequests on /welcome). Calls already handed to the network do
 * not count: the browser never reports some of them as finished, and waiting
 * for those failed 1.8 in most runs (24/11).
 *
 * Known limit: the throttle's counters mirror nginx's per-IP budget, which a
 * run spends. A second run started right after another can wait on the throttle
 * for longer than the 20 s expect timeout, so a case that waits here (1.8) or on
 * a page (1.9) may fail with no fault in the app. Wait about a minute between
 * runs; the error message and tests/e2e/README.md say the same.
 */
export async function press(
  target: Locator,
  { afterActions = false }: { afterActions?: boolean } = {},
): Promise<void> {
  await expect
    .poll(
      () =>
        target
          .evaluate(
            (element) =>
              Object.keys(element).some((key) =>
                key.startsWith("__reactProps$"),
              ),
            undefined,
            { timeout: 1_000 },
          )
          .catch(() => false),
      { message: "the element was never hydrated by React" },
    )
    .toBe(true);
  if (afterActions) {
    const state = openActions.get(target.page().context());
    try {
      await expect
        .poll(
          () =>
            !state ||
            (state.open.size === 0 &&
              Date.now() - state.lastStart >= ACTIONS_QUIET_MS),
        )
        .toBe(true);
    } catch {
      throw new Error(
        `Server Actions still held by the test throttle before the click: ${state ? describeOpen(state) : "none"}. ` +
          "If level C ran a moment ago, its rate-limit budget is not back yet: wait about a minute and rerun (tests/e2e/README.md, Run).",
      );
    }
  }
  await target.click();
}

// Every element a test types into or clicks: until React has wired each one up,
// typing may be lost and a click sends the form as a plain POST (see press).
const CONTROLS = "form, input, textarea, select, button";

/**
 * Opens `path` and waits until React has hydrated the page: some element
 * carries React's `__reactProps$…` mark, and so does every form control the
 * server rendered. Elements React adds later carry the mark from the start.
 */
export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect
    .poll(
      () =>
        page
          .evaluate((selector) => {
            const hydrated = (element: Element) =>
              Object.keys(element).some((key) =>
                key.startsWith("__reactProps$"),
              );
            return (
              [...document.body.querySelectorAll("*")].some(hydrated) &&
              [...document.querySelectorAll(selector)].every(hydrated)
            );
          }, CONTROLS)
          .catch(() => false),
      { message: `${path} was never hydrated by React` },
    )
    .toBe(true);
}

export interface CaseArgs {
  page: Page;
  world: World;
  /** A second, separate browser session: another person at the same time. */
  another: () => Promise<Page>;
}

/**
 * In place of a spec: the test starts from what the test before it in the same
 * file left, without a reset. For cases that share records Core changes over
 * time (a motion it opens and closes), in a file run with
 * `test.describe.configure({ mode: "serial" })`.
 */
export const SAME_WORLD = "same world as the test before";
// Each SAME_WORLD test belongs to the test with a spec declared before it in
// its file (`owner`, fixed when the file loads), and starts only from that
// test's records: one worker runs every file in turn, and -g can leave the
// owner out.
let declaredOwner: string | undefined;
let last: { owner: string; world: World } | undefined;

/**
 * One level C test of one case (`id`, e.g. "1.4"): `spec` says what exists
 * before it runs (see given), `fn` gets the page and what the fixtures made.
 * The title carries "<id>-C" so the report finds it (tests/e2e/cases.mjs).
 */
export function caseTest(
  id: string,
  title: string,
  spec: object | (() => object) | typeof SAME_WORLD,
  fn: (args: CaseArgs) => Promise<void>,
): void {
  if (!knownCases.has(id))
    throw new Error(`case ${id} is not in tests/CASES.md; add it there first`);
  const name = `${id}-C ${title}`;
  const owner = spec === SAME_WORLD ? declaredOwner : name;
  if (spec !== SAME_WORLD) declaredOwner = name;
  test(name, async ({ page, browser }) => {
    await throttleActions(page.context());
    let world: World;
    try {
      if (spec === SAME_WORLD) {
        if (owner === undefined || last?.owner !== owner) {
          throw new Error(`setup failed: ${owner ?? "no earlier test"} did not run first and set up the records this one starts from`);
        }
        world = last.world;
      } else {
        last = undefined;
        world = given(typeof spec === "function" ? spec() : spec);
        last = { owner: name, world };
      }
    } catch (error) {
      // The assertion never ran: BLOCKED, not FAIL (same rule as level B, lib.mjs).
      test.info().annotations.push({
        type: "BLOCKED",
        description: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    await fn({ page, world, another: () => newSession(browser) });
  });
}

async function newSession(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    baseURL: config.E2E_BASE_URL,
    ignoreHTTPSErrors: true,
  });
  await throttleActions(context);
  return context.newPage();
}

/**
 * A call to Core's API as the superuser, for what the product has no screen for
 * (docs/OPERATIONS.md: the superuser reviews organisation requests by API).
 */
export async function asSuperuser(
  page: Page,
  world: World,
  method: "PATCH" | "GET",
  path: string,
  body?: object,
): Promise<unknown> {
  const reply = await page.request.fetch(`/api/core${path}`, {
    method,
    headers: {
      authorization: `Bearer ${world.superuser.token}`,
      "content-type": "application/json",
    },
    data: body,
  });
  expect(reply.status(), `${method} ${path} answered ${reply.status()}`).toBe(
    200,
  );
  return reply.json();
}

/** A case with no browser check: the report shows NOT_IN_SCOPE and why. */
export function notInScope(id: string, title: string, why: string): void {
  if (!knownCases.has(id))
    throw new Error(`case ${id} is not in tests/CASES.md; add it there first`);
  test(`${id}-C ${title}`, async () => {
    test.info().annotations.push({ type: "NOT_IN_SCOPE", description: why });
    test.skip(true, why);
  });
}

/** Signs in through the real form and waits until the app has left /login. */
export async function signIn(
  page: Page,
  address: string,
  password = PASSWORD,
): Promise<void> {
  await open(page, "/login");
  await page.getByLabel("Email").fill(address);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await press(page.getByRole("button", { name: "Sign in", exact: true }));
  await expect(page).not.toHaveURL(/\/login/);
}

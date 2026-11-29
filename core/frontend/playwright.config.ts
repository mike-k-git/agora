import { defineConfig } from "@playwright/test";

/**
 * Level C of the flow tests (tests/CASES.md): the real pages and the BFF on the
 * throwaway stack that `sh tests/e2e/stack.sh up` starts. Run it through
 * `sh tests/e2e/run.sh`, which sets the variables below; it is not part of
 * `npm test` or `npm run check`.
 *
 * One worker, one test at a time: every test resets Core's database and seeds
 * only its own records, so two tests at once would erase each other's.
 */
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  // A step that waits on a Server Action can sit up to 6 s in the tests' own
  // throttle (e2e/support.ts, nginx's one-per-6-s limit per action) before the
  // page does its own work; refreshAccess runs on most pages and spends that
  // budget first. 20 s covers the hold with margin; a step that never finishes
  // still fails.
  expect: { timeout: 20_000 },
  // Only our reporter: Playwright's own would print page text and error values
  // into the log (#267, condition c: nothing secret in reports or logs).
  reporter: [["./e2e/reporter.ts"]],
  use: {
    baseURL: process.env.E2E_BASE_URL,
    // The app answers in the request's language (#324) and the tests look up
    // English labels: pin it so the machine's language does not matter.
    locale: "en-US",
    // The stack's own self-signed CA (`make certs` in the clone), on localhost only.
    ignoreHTTPSErrors: true,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});

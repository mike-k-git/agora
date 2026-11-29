// The stack runs Next's dev server, which compiles a page the first time it is
// asked for; that can take longer than a test waits. Ask for every page the
// tests use once before the first test, so a cold compile is not a failure.
import { request } from "@playwright/test";

const PAGES = [
  "/login",
  "/register",
  "/privacy",
  "/terms",
  "/welcome",
  "/settings",
  "/join",
  "/dashboard",
  "/units",
];

export default async function globalSetup(): Promise<void> {
  const base = process.env.E2E_BASE_URL;
  if (!base)
    throw new Error(
      "E2E_BASE_URL is not set; run the tests through: sh tests/e2e/run.sh",
    );
  const context = await request.newContext({
    baseURL: base,
    ignoreHTTPSErrors: true,
  });
  for (const path of PAGES) {
    // Signed out, the app pages answer with a redirect; either way they compile.
    await context.get(path, { timeout: 120_000 });
  }
  await context.dispose();
}

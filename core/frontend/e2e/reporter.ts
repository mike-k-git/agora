// Writes one JSON line per level C test to the flow run's results file
// (E2E_RESULTS, set by tests/e2e/run.sh), in the shape tests/e2e/report.mjs
// reads, and one plain line per test to the terminal. It prints and records the
// first line of a failure only, redacted: Playwright's own reporters would put
// page text and values into the log (#267, condition c).
import { appendFileSync } from "node:fs";

import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

import { redact } from "./redact";

type Outcome = "PASS" | "FAIL" | "BLOCKED" | "NOT_IN_SCOPE" | "NOT_RUN";

const MAX_DETAIL = 300;

function outcomeOf(
  test: TestCase,
  result: TestResult,
): { result: Outcome; detail: string } {
  const scope = test.annotations.find((a) => a.type === "NOT_IN_SCOPE");
  if (scope) return { result: "NOT_IN_SCOPE", detail: scope.description ?? "" };
  if (result.status === "skipped")
    return { result: "NOT_RUN", detail: "skipped" };
  if (result.status === "passed") return { result: "PASS", detail: "" };
  // caseTest marks a failed setup (support.ts): the assertion never ran.
  const blocked = test.annotations.find((a) => a.type === "BLOCKED");
  if (blocked)
    return {
      result: "BLOCKED",
      detail: redact(blocked.description ?? "").slice(0, MAX_DETAIL),
    };
  // Strip terminal colour codes, keep the first line.
  const raw = String(result.error?.message ?? result.status).replace(
    /\u001b\[[0-9;]*m/g,
    "",
  );
  // The error line and the locator under it say what was being looked for.
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const detail = redact(lines.slice(0, 2).join(" ")).slice(0, MAX_DETAIL);
  // A failed setup means the assertion never ran (same rule as level B).
  return {
    result: detail.startsWith("setup failed") ? "BLOCKED" : "FAIL",
    detail,
  };
}

export default class LevelCReporter implements Reporter {
  private failed = 0;

  onTestEnd(test: TestCase, result: TestResult): void {
    const id = /^(\d+\.\d+)-C\b/.exec(test.title)?.[1];
    const { result: outcome, detail } = outcomeOf(test, result);
    if (outcome === "FAIL" || outcome === "BLOCKED") this.failed += 1;
    console.log(
      `${outcome.padEnd(12)} ${test.title}${detail ? `\n             ${detail}` : ""}`,
    );
    const file = process.env.E2E_RESULTS;
    if (file && id) {
      appendFileSync(
        file,
        `${JSON.stringify({ level: "C", id, result: outcome, detail })}\n`,
      );
    }
  }

  onEnd(): void {
    if (this.failed)
      console.log(`\nlevel C: ${this.failed} test(s) did not pass`);
  }
}

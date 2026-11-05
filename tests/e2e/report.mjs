// Writes tests/e2e/report.md from the results the checks and the journey
// recorded (one JSON line each) and the case catalogue (tests/CASES.md).
//
//   node tests/e2e/report.mjs <results.jsonl> <report.md> <source>
// <source> names the revisions of the stack and of the tests (run.sh).
import { readFileSync, writeFileSync } from "node:fs";

import { citations, readCases } from "./cases.mjs";

const [resultsFile, reportFile, source = "revisions unknown"] = process.argv.slice(2);

const STEPS = {
  1: "Accounts: sign up, log in, profile",
  2: "Organisation requested and approved; units and invites",
  3: "Invitee joins a unit",
  10: "Account export and erasure",
};

// Steps without cases yet: the PR that builds a step adds them (epic DoDs).
const LATER = [
  [4, "Draft a motion, read motions", "BLOCKED", "no motion routes in Core; contract: the #251 stack"],
  [5, "Publish a motion, open it on time", "BLOCKED", "no motion routes in Core; contract: the #251 stack"],
  [6, "Cast and withdraw a vote", "BLOCKED", "contract: BACKEND-CONTRACT.md §2.2, VMS ballots, #253"],
  [7, "Seal, cancel, results, receipt", "BLOCKED", "contract: BACKEND-CONTRACT.md §2.2, VMS, #264–#266, #268"],
  [8, "Verify a result", "BLOCKED", "contract: VMS receipt + verifier.py, #193"],
  [9, "Notifications, dashboard, search", "BLOCKED", "contract: BACKEND-CONTRACT.md §2.3, §2.5"],
  [11, "Deploy", "NOT_IN_SCOPE", "not an API flow"],
  [12, "Monitoring", "NOT_IN_SCOPE", "not an API flow"],
  [13, "Clean clone", "NOT_IN_SCOPE", "not an API flow"],
];

const records = readFileSync(resultsFile, "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line));
// Level B checks carry an id and no level; level C records carry level "C"
// (core/frontend/e2e/reporter.ts), level A ones level "A".
// A case can have several records (a rerun, two tests with one ID): the worst one
// stands for the case, so a failure is never hidden by a later pass (#267: any
// FAIL fails the rule).
const SEVERITY = ["FAIL", "BLOCKED", "NOT_RUN", "NOT_IN_SCOPE", "PASS"];
const rank = (r) => (SEVERITY.includes(r.result) ? SEVERITY.indexOf(r.result) : 0);
function worstById(list) {
  const byId = new Map();
  for (const r of list) {
    const seen = byId.get(r.id);
    if (!seen || rank(r) < rank(seen)) byId.set(r.id, r);
  }
  return byId;
}
const checks = worstById(records.filter((r) => r.id && !r.level));
const cResults = worstById(records.filter((r) => r.level === "C" && r.id));
const journey = records.filter((r) => r.journey);
const cases = readCases();
const levelA = citations("A");
const levelC = citations("C");
// Level A: Core's own API tests, one record per test (level-a-reporter.mjs),
// plus one record with the run's exit status (run.sh).
const aRun = records.find((r) => r.level === "A" && "run" in r);
const aTests = records.filter((r) => r.level === "A" && r.name);

const cell = (text) => String(text ?? "").replaceAll("|", "\\|");
const stepOf = (id) => Number(id.split(".")[0]);
const resultOf = (id) => checks.get(id)?.result ?? "NOT_RUN";
// An empty cell is explicit (#267): no mapped test is NOT_RUN, never a pass.
const cited = (found, id) => (found[id] ? `test: ${found[id].join(", ")}` : "NOT_RUN: no mapped test");
// Level C: the browser test's own result when it ran, else what the catalogue finds.
function levelCCell(id) {
  const r = cResults.get(id);
  if (!r) return cited(levelC, id);
  return r.detail ? `${r.result}: ${r.detail}` : r.result;
}
// A cell is PASS only if every test naming "<id>-A" passed (tests/CASES.md).
// Citations come from this working tree; the tests ran in the stack's image.
function levelACell(id) {
  if (!aRun) return "NOT_RUN: level A not run";
  const pattern = new RegExp(`(?<![\\d.])${id.replace(".", "\\.")}-A\\b`);
  const named = aTests.filter((t) => pattern.test(t.name));
  const failed = named.filter((t) => t.outcome === "fail");
  if (failed.length) return `FAIL: ${failed.map((t) => t.name).join("; ")}`;
  const skipped = named.filter((t) => t.outcome === "skip");
  if (skipped.length) return `NOT_RUN: skipped: ${skipped.map((t) => t.name).join("; ")}`;
  if (named.length) return `PASS (${named.length} test${named.length === 1 ? "" : "s"})`;
  const files = levelA[id] ?? [];
  const api = files.filter((f) => f.startsWith("core/backend/tests/api/"));
  if (api.length) return `NOT_RUN: cited in ${api.join(", ")}, but no test name carries it`;
  if (files.length) {
    const dirs = [...new Set(files.map((f) => f.split("/").slice(0, 4).join("/")))];
    return `NOT_RUN: cited in ${dirs.join(", ")}, not run here`;
  }
  return "NOT_RUN: no mapped test";
}

const lines = [
  `# Flow report — ${new Date().toISOString()} — ${source}`,
  "",
  "Level A: Core's in-process tests. The default flow runner runs `core/backend/tests/api` in the stack's tools image. Level B: Core's API through nginx on a throwaway stack. Level C: the browser and BFF. Case IDs, rules and levels: `tests/CASES.md`.",
];
if (aRun) {
  const n = (outcome) => aTests.filter((t) => t.outcome === outcome).length;
  lines.push("", `Level A run: ${n("pass")} pass, ${n("fail")} fail, ${n("skip")} skipped, exit ${aRun.run}.`);
}

lines.push("", "## Summary", "", "| Step | PASS | FAIL | BLOCKED | NOT_RUN |", "| --- | --- | --- | --- | --- |");
const summaryRows = new Map();
for (const [step, title] of Object.entries(STEPS)) {
  const ids = [...cases.keys()].filter((id) => stepOf(id) === Number(step));
  const count = (result) => ids.filter((id) => resultOf(id) === result).length;
  summaryRows.set(Number(step), `| ${step}. ${title} | ${["PASS", "FAIL", "BLOCKED", "NOT_RUN"].map(count).join(" | ")} |`);
}
for (const [step, title, result, detail] of LATER) {
  summaryRows.set(step, `| ${step}. ${title} | ${result}: ${cell(detail)} | | | |`);
}
for (const step of [...summaryRows.keys()].sort((a, b) => a - b)) {
  lines.push(summaryRows.get(step));
}
const journeyCount = (result) => journey.filter((r) => r.result === result).length;
lines.push(`| Journey, steps 1–3 | ${["PASS", "FAIL", "BLOCKED"].map(journeyCount).join(" | ")} | ${journey.length ? 0 : 1} |`);

// The same checks read in ID order, as if the flow stopped at the first one
// that did not pass. Each check still ran on its own records.
const ordered = [...cases.keys()].filter((id) => stepOf(id) in STEPS);
const stop = ordered.find((id) => resultOf(id) !== "PASS");
lines.push("", "## In ID order", "");
lines.push(
  stop
    ? `Read in ID order, the flow stops at **${stop}** (${resultOf(stop)}): ${cell(cases.get(stop).rule)}.`
    : "Read in ID order, every case passes.",
);
lines.push(
  "",
  ordered
    .map((id) => {
      const result = resultOf(id);
      return `${id} ${result === "PASS" ? "✓" : result}`;
    })
    .join(" → "),
);

lines.push("", "## Cases by level", "", "| ID | Rule | A (Core) | B (API) | C (browser) | #267 |", "| --- | --- | --- | --- | --- | --- |");
for (const id of ordered) {
  const c = cases.get(id);
  lines.push(`| ${id} | ${cell(c.rule)} | ${cell(levelACell(id))} | ${resultOf(id)} | ${cell(levelCCell(id))} | ${cell(c.alias)} |`);
}

lines.push("", "## Journey", "");
if (journey.length === 0) {
  lines.push("NOT_RUN.");
} else {
  lines.push("| # | Cases | Checkpoint | Result | Detail |", "| --- | --- | --- | --- | --- |");
  journey.forEach((r, i) => {
    lines.push(`| ${i + 1} | ${r.ids.join(", ")} | ${cell(r.journey)} | ${r.result} | ${cell(r.detail)} |`);
  });
}

// Every failed level A test, whether or not it names a case: what failed, where
// and how, never the error's message or values (level-a-reporter.mjs).
const aFailures = aTests.filter((t) => t.outcome === "fail");
if (aRun) {
  lines.push("", "## Level A tests that failed", "");
  if (aFailures.length === 0) {
    lines.push(aRun.run === 0 ? "None." : `None reported, but the level A run exited ${aRun.run}.`);
  } else {
    lines.push("| Test | Where | Failure |", "| --- | --- | --- |");
    for (const t of aFailures) {
      const f = t.failure ?? {};
      const how = [f.failureType, f.error, f.operator && `operator ${f.operator}`].filter(Boolean).join(", ");
      lines.push(`| ${cell(t.name)} | ${cell(f.at ?? t.file ?? "unknown")} | ${cell(how || "unknown")} |`);
    }
    lines.push(
      "",
      "The report leaves out error messages and values (they may quote a token or a password). To see them, rerun one test on your machine:",
      "",
      "```sh",
      "docker exec agora-e2e-fixtures pnpm exec tsx --test --test-name-pattern='<test name>' tests/api/<file>.test.ts",
      "```",
    );
  }
}

const problems = ordered.filter((id) => resultOf(id) !== "PASS");
lines.push("", "## Checks that did not pass", "");
if (problems.length === 0) {
  lines.push("None.");
} else {
  lines.push("| ID | Result | Detail | Source |", "| --- | --- | --- | --- |");
  for (const id of problems) {
    lines.push(`| ${id} | ${resultOf(id)} | ${cell(checks.get(id)?.detail ?? "no level B check")} | ${cell(cases.get(id).source)} |`);
  }
}

writeFileSync(reportFile, `${lines.join("\n")}\n`);
console.log(lines.join("\n"));

// Any failed level A test fails the run, whether or not it names a case, and so
// does a level A run that exited non-zero or gave no result (#267: any FAIL
// fails). Cells without a mapped test stay NOT_RUN either way.
if (aRun) {
  let why = null;
  if (aFailures.length) why = `level A: ${aFailures.length} test${aFailures.length === 1 ? "" : "s"} failed; see "Level A tests that failed"`;
  else if (aTests.length === 0) why = "level A gave no result";
  else if (aRun.run !== 0) why = `level A exited ${aRun.run} with no failed test reported`;
  if (why) {
    console.error(why);
    process.exitCode = 3;
  }
}

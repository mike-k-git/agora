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
};

// Steps without cases yet: the PR that builds a step adds them (epic DoDs).
const LATER = [
  [4, "Draft a motion, read motions", "BLOCKED", "no motion routes in Core; contract: the #251 stack"],
  [5, "Publish a motion, open it on time", "BLOCKED", "no motion routes in Core; contract: the #251 stack"],
  [6, "Cast and withdraw a vote", "BLOCKED", "contract: BACKEND-CONTRACT.md §2.2, VMS ballots, #253"],
  [7, "Seal, cancel, results, receipt", "BLOCKED", "contract: BACKEND-CONTRACT.md §2.2, VMS, #264–#266, #268"],
  [8, "Verify a result", "BLOCKED", "contract: VMS receipt + verifier.py, #193"],
  [9, "Notifications, dashboard, search", "BLOCKED", "contract: BACKEND-CONTRACT.md §2.3, §2.5"],
  [10, "Export and delete data", "BLOCKED", "contract: RFC D11 (erasure built; export and organisation delete: none)"],
  [11, "Deploy", "NOT_IN_SCOPE", "not an API flow"],
  [12, "Monitoring", "NOT_IN_SCOPE", "not an API flow"],
  [13, "Clean clone", "NOT_IN_SCOPE", "not an API flow"],
];

const records = readFileSync(resultsFile, "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line));
const checks = new Map(records.filter((r) => r.id).map((r) => [r.id, r]));
const journey = records.filter((r) => r.journey);
const cases = readCases();
const levelA = citations("A");
const levelC = citations("C");

const cell = (text) => String(text ?? "").replaceAll("|", "\\|");
const stepOf = (id) => Number(id.split(".")[0]);
const resultOf = (id) => checks.get(id)?.result ?? "NOT_RUN";
// An empty cell is explicit (#267): no mapped test is NOT_RUN, never a pass.
const cited = (found, id) => (found[id] ? `test: ${found[id].join(", ")}` : "NOT_RUN: no mapped test");

const lines = [
  `# Flow report — ${new Date().toISOString()} — ${source}`,
  "",
  "Level B: Core's API through nginx on a throwaway stack. Case IDs, rules and levels: `tests/CASES.md`.",
];

lines.push("", "## Summary", "", "| Step | PASS | FAIL | BLOCKED | NOT_RUN |", "| --- | --- | --- | --- | --- |");
for (const [step, title] of Object.entries(STEPS)) {
  const ids = [...cases.keys()].filter((id) => stepOf(id) === Number(step));
  const count = (result) => ids.filter((id) => resultOf(id) === result).length;
  lines.push(`| ${step}. ${title} | ${["PASS", "FAIL", "BLOCKED", "NOT_RUN"].map(count).join(" | ")} |`);
}
for (const [step, title, result, detail] of LATER) {
  lines.push(`| ${step}. ${title} | ${result}: ${cell(detail)} | | | |`);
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
  lines.push(`| ${id} | ${cell(c.rule)} | ${cell(cited(levelA, id))} | ${resultOf(id)} | ${cell(cited(levelC, id))} | ${cell(c.alias)} |`);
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

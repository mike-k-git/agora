// Controls for how the flow report treats level A. They need no stack:
//
//   node --test tests/e2e/report.test.mjs
//
// (1) Any failed level A test fails the run, with or without a case ID, and so
//     does a level A run that exited non-zero; cells without a mapped test stay
//     NOT_RUN. (2) Level A failures reach no channel with their values: a test
//     that fails on a marker leaves the marker out of the reporter's output,
//     stderr and the report. (3) A case with a failure and a pass shows the
//     failure, at level B and level C. (4) An invite token in a URL never
//     reaches a failure detail. (5) A browser case declared with caseTest but
//     without a result stays NOT_RUN and names its spec.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const MARKER = "PRIVATE_REPORT_CONTROL_20261102";
const ERROR_NAME_MARKER = "PRIVATE_REPORT_ERROR_NAME";
const OPERATOR_MARKER = "PRIVATE_REPORT_OPERATOR";

const pass = { level: "A", name: "passes", file: "tests/api/a.test.ts", outcome: "pass" };
const unmappedFail = {
  level: "A",
  name: "fails without a case ID",
  file: "tests/api/a.test.ts",
  outcome: "fail",
  failure: { at: "tests/api/a.test.ts:9:3", failureType: "testCodeFailure", error: "AssertionError", operator: "strictEqual" },
};

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "agora-report-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Runs report.mjs on the given result records (a hang fails after 30 s); returns its exit code, output and report.
function report(records) {
  return withDir((dir) => {
    const results = join(dir, "results.jsonl");
    const md = join(dir, "report.md");
    writeFileSync(results, records.map((r) => `${JSON.stringify(r)}\n`).join(""));
    const run = spawnSync(process.execPath, [join(here, "report.mjs"), results, md, "control"], { encoding: "utf8", timeout: 30000 });
    return { code: run.status, stdout: run.stdout, stderr: run.stderr, md: readFileSync(md, "utf8") };
  });
}

// The A column of "Cases by level", one entry per case.
const levelAColumn = (md) =>
  md
    .split("## Cases by level")[1]
    .split("## Journey")[0]
    .split("\n")
    .filter((line) => /^\| \d+\.\d+ \|/.test(line))
    .map((line) => line.split(" | ")[2]);

// One row of "Cases by level": [id, rule, A, B, C, alias].
const caseRow = (md, id) =>
  md
    .split("## Cases by level")[1]
    .split("\n")
    .find((line) => line.startsWith(`| ${id} |`))
    .split(" | ");

test("a clean level A run passes", () => {
  assert.equal(report([pass, { level: "A", run: 0 }]).code, 0);
});

test("Step 10 shows mapped Core results and keeps unrun stack and browser checks NOT_RUN", () => {
  const exportTest = { ...pass, name: "10.1-A: exports the authenticated account" };
  const r = report([exportTest, { level: "A", run: 0 }]);
  assert.equal(r.code, 0);
  assert.match(r.md, /^\| 9\.[^\n]+\n\| 10\. Account export and erasure [^\n]+\n\| 11\. Deploy /m);
  const step10 = r.md.split("## Cases by level")[1].split("## Journey")[0]
    .split("\n").filter((line) => /^\| 10\.\d+ \|/.test(line));
  assert.match(step10.find((row) => row.startsWith("| 10.1 |")), /\| PASS \(1 test\) \|/);
  assert.match(step10.find((row) => row.startsWith("| 10.6 |")), /NOT_RUN: cited in core\/backend\/tests\/database, not run here/);
  for (const row of step10) assert.match(row, /\| NOT_RUN \| NOT_RUN: no mapped test \| F10 \|$/);
});

test("a browser case declared with caseTest but without a result stays NOT_RUN and names its spec", () => {
  const r = report([pass, { level: "A", run: 0 }]);
  for (const [id, spec] of [["1.1", "step1-account"], ["2.1", "step2-organisation"], ["3.7", "step3-joining"]]) {
    assert.equal(caseRow(r.md, id)[4], `NOT_RUN: mapped in core/frontend/e2e/${spec}.spec.ts, not run here`);
  }
});

test("a failed level A test without a case ID fails the run; unmapped cells stay NOT_RUN", () => {
  const r = report([pass, unmappedFail, { level: "A", run: 1 }]);
  assert.equal(r.code, 3);
  assert.match(r.md, /\| fails without a case ID \| tests\/api\/a\.test\.ts:9:3 \| testCodeFailure, AssertionError, operator strictEqual \|/);
  const cells = levelAColumn(r.md);
  assert.ok(cells.length > 0);
  for (const c of cells) assert.match(c, /^NOT_RUN/);
});

test("a level A run that exited non-zero without a failed test fails the run", () => {
  const r = report([pass, { level: "A", run: 1 }]);
  assert.equal(r.code, 3);
  assert.match(r.md, /None reported, but the level A run exited 1\./);
});

test("a level A run with no result fails the run", () => {
  assert.equal(report([{ level: "A", run: 0 }]).code, 3);
});

test("run.sh gives level A no reporter but the level A one", () => {
  const reporters = [...readFileSync(join(here, "run.sh"), "utf8").matchAll(/--test-reporter=(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(reporters, ["./e2e/level-a-reporter.mjs"]);
});

test("level A failures leave their values out of every channel", () => {
  withDir((dir) => {
    const failing = join(dir, "marker.test.mjs");
    writeFileSync(
      failing,
      [
        'import assert from "node:assert";',
        'import test from "node:test";',
        `test("asserts", () => { assert.equal("${MARKER}", "other"); });`,
        `test("throws", () => { throw new TypeError("${MARKER}"); });`,
        `test("logs", () => { console.log("${MARKER}"); console.error("${MARKER}"); assert.fail("${MARKER}"); });`,
        'test("hangs", { timeout: 100 }, () => new Promise(() => {}));',
        `test("custom error name", () => { const error = new Error("failure"); error.name = "${ERROR_NAME_MARKER}"; throw error; });`,
        `test("custom operator", () => { throw new assert.AssertionError({ operator: "${OPERATOR_MARKER}" }); });`,
        "",
      ].join("\n"),
    );
    // The same reporter setup as run.sh: the level A reporter alone, on stdout.
    const run = spawnSync(
      process.execPath,
      ["--test", `--test-reporter=${join(here, "fixtures/level-a-reporter.mjs")}`, "--test-reporter-destination=stdout", failing],
      // Without NODE_TEST_CONTEXT, which would make it a child of this run.
      { cwd: dir, encoding: "utf8", timeout: 30000, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT")) },
    );
    assert.notEqual(run.status, 0);
    for (const marker of [MARKER, ERROR_NAME_MARKER, OPERATOR_MARKER]) {
      assert.ok(!run.stdout.includes(marker), "marker in the reporter's JSONL");
      assert.ok(!run.stderr.includes(marker), "marker on reporter stderr");
    }
    const records = run.stdout
      .split("\n")
      .filter((line) => line.startsWith('{"level":"A",'))
      .map((line) => JSON.parse(line));
    assert.equal(records.filter((r) => r.outcome === "fail").length, 6);
    assert.ok(records.every((r) => r.failure?.at && r.failure.failureType));
    assert.equal(records.find((r) => r.name === "custom error name").failure.error, null);
    const customOperator = records.find((r) => r.name === "custom operator").failure;
    assert.equal(customOperator.error, "AssertionError");
    assert.equal(customOperator.operator, null);

    const r = report([...records, { level: "A", run: run.status }]);
    assert.equal(r.code, 3);
    for (const marker of [MARKER, ERROR_NAME_MARKER, OPERATOR_MARKER]) {
      for (const channel of [r.md, r.stdout, r.stderr]) {
        assert.ok(!channel.includes(marker), "marker in report output");
      }
    }
    assert.match(r.md, /\| asserts \| marker\.test\.mjs:3:\d+ \| testCodeFailure, AssertionError, operator == \|/);
    assert.match(r.md, /\| hangs \| marker\.test\.mjs:6 \(test start\) \| testTimeoutFailure \|/);
  });
});

test("a failure and a pass for one case show the failure, at level B and level C", () => {
  for (const order of ["fail first", "pass first"]) {
    const b = [
      { id: "1.1", result: "FAIL", detail: "control" },
      { id: "1.1", result: "PASS", detail: "" },
    ];
    const c = [
      { level: "C", id: "1.1", result: "FAIL", detail: "control" },
      { level: "C", id: "1.1", result: "PASS", detail: "" },
    ];
    if (order === "pass first") {
      b.reverse();
      c.reverse();
    }
    const r = report([pass, { level: "A", run: 0 }, ...b, ...c]);
    const row = caseRow(r.md, "1.1");
    assert.equal(row[3], "FAIL", `level B, ${order}`);
    assert.equal(row[4], "FAIL: control", `level C, ${order}`);
  }
});

test("an invite token in a URL is redacted at level B and level C", async () => {
  const token = "INVITE_TOKEN_CONTROL_20261116";
  // lib.mjs reads the stack's settings when loaded: give it dummy ones.
  process.env.E2E_STATE = "/dev/null";
  process.env.E2E_BASE_URL ??= "https://localhost:8443";
  process.env.E2E_FIXTURES ??= "none";
  process.env.E2E_RESULTS ??= "/dev/null";
  const { redact: redactB } = await import("./lib.mjs");
  const { redact: redactC } = await import("../../core/frontend/e2e/redact.ts");
  for (const url of [
    `https://localhost:8443/join#invite=${token}`,
    `https://localhost:8443/join?invite=${token}`,
    `page.goto: net::ERR_ABORTED at https://localhost:8443/join?x=1&invite=${token}#a`,
  ]) {
    for (const [level, fn] of [["B", redactB], ["C", redactC]]) {
      const out = fn(url);
      assert.ok(!out.includes(token), `level ${level}: ${out}`);
      assert.match(out, /invite=\[redacted\]/);
    }
  }
});

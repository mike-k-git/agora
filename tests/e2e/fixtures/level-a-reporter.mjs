// Node test reporter for level A (Core's own API tests): one JSON line per
// test, so report.mjs can match case IDs ("2.5-A") in test names and list the
// tests that failed. It is the run's only reporter: a test's console output and
// an error's message, expected and actual values never leave the container
// (they may quote a token or a password). A failure keeps the location and
// failure type, plus an error name and assertion operator when allowlisted.
//
//   tsx --test --test-reporter=./e2e/level-a-reporter.mjs tests/api/*.test.ts
import { relative } from "node:path";

const errorNames = new Set([
  "AggregateError",
  "AssertionError",
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

const assertionOperators = new Set([
  "==",
  "!=",
  "deepEqual",
  "deepStrictEqual",
  "doesNotMatch",
  "doesNotReject",
  "doesNotThrow",
  "fail",
  "match",
  "notDeepEqual",
  "notDeepStrictEqual",
  "notStrictEqual",
  "rejects",
  "strictEqual",
  "throws",
]);

// "<path>:<line>:<column>" from the first stack frame inside the test's file.
function where(stack, file) {
  if (!file) return null;
  const path = file.replace(/^file:\/\//, "");
  for (const frame of String(stack ?? "").split("\n")) {
    const at = frame.indexOf(`${path}:`);
    if (at === -1) continue;
    const m = /^:(\d+):(\d+)/.exec(frame.slice(at + path.length));
    if (m) return `${relative(process.cwd(), path)}:${m[1]}:${m[2]}`;
  }
  return null;
}

function failure(data) {
  const error = data.details?.error ?? {};
  const cause = error.cause instanceof Error ? error.cause : null;
  const name = cause?.name;
  const operator = cause?.operator;
  const file = data.file ? relative(process.cwd(), data.file.replace(/^file:\/\//, "")) : null;
  return {
    at: where(cause?.stack, data.file) ?? (file && data.line ? `${file}:${data.line} (test start)` : null),
    failureType: typeof error.failureType === "string" ? error.failureType : null,
    error: errorNames.has(name) ? name : null,
    operator: assertionOperators.has(operator) ? operator : null,
  };
}

export default async function* levelA(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { name, file, details, skip, todo } = event.data;
    if (details?.type === "suite") continue;
    // A skipped or todo test reports test:pass; it proved nothing.
    const outcome = event.type === "test:fail" ? "fail" : skip !== undefined || todo !== undefined ? "skip" : "pass";
    const record = { level: "A", name, file: file ? relative(process.cwd(), file.replace(/^file:\/\//, "")) : null, outcome };
    if (outcome === "fail") record.failure = failure(event.data);
    yield `${JSON.stringify(record)}\n`;
  }
}

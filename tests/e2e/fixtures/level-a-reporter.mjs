// Node test reporter for level A (Core's own API tests): one JSON line per
// test, name and outcome only, so report.mjs can match case IDs ("2.5-A") in
// test names. Error details stay out (they may quote a token or a password).
//
//   tsx --test --test-reporter=./e2e/level-a-reporter.mjs tests/api/*.test.ts
import { relative } from "node:path";

export default async function* levelA(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { name, file, details, skip, todo } = event.data;
    if (details?.type === "suite") continue;
    // A skipped or todo test reports test:pass; it proved nothing.
    const outcome = event.type === "test:fail" ? "fail" : skip !== undefined || todo !== undefined ? "skip" : "pass";
    yield `${JSON.stringify({ level: "A", name, file: file ? relative(process.cwd(), file) : null, outcome })}\n`;
  }
}

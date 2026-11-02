// Reads the case catalogue (tests/CASES.md) and finds which tests cite a case
// at levels A and C. Shared by lib.mjs (the checks) and report.mjs.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CASES_FILE = join(ROOT, "tests", "CASES.md");

// Rows "| 2.5 | rule | source | #267 |"; the order of the file is kept.
export function readCases(file = CASES_FILE) {
  const cases = new Map();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length >= 6 && /^\d+\.\d+$/.test(cells[1])) {
      cases.set(cells[1], { id: cells[1], rule: cells[2], source: cells[3], alias: cells[4] });
    }
  }
  return cases;
}

// Where each level's tests live; a test cites a case as "2.5-A" or "2.5-C".
const LEVEL_DIRS = { A: ["core/backend/tests"], C: ["core/frontend/tests", "core/frontend/e2e"] };
const SKIP = new Set(["node_modules", ".next", "generated", "dist"]);

function files(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}

// { "2.5": ["core/backend/tests/database/x.test.ts"], ... } for one level.
export function citations(level) {
  const found = {};
  const pattern = new RegExp(`(?<![\\d.])(\\d+\\.\\d+)-${level}\\b`, "g");
  for (const dir of LEVEL_DIRS[level]) {
    for (const file of files(join(ROOT, dir))) {
      for (const [, id] of readFileSync(file, "utf8").matchAll(pattern)) {
        const name = relative(ROOT, file);
        found[id] ??= [];
        if (!found[id].includes(name)) found[id].push(name);
      }
    }
  }
  return found;
}

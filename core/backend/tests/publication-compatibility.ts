import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { createPublicationTestDatabase, publicationDatabaseUrl } from "./helpers/publication-database";

// Deliberately separate from migration deployment: run the WHOLE existing suite
// with candidate SQL in its shared DB. Tests that own historical migration DBs
// still construct those specific old schemas; a green result alone must not be
// advertised as every nested database having the candidate installed.
async function main() {
  const database = await createPublicationTestDatabase();
  try {
    const directory = resolve(__dirname, "database");
    const files = (await readdir(directory)).filter((name) => name.endsWith(".test.ts")).sort().map((name) => resolve(directory, name));
    const url = publicationDatabaseUrl(database);
    process.exitCode = await new Promise<number>((done, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", ...files], {
        env: { ...process.env, DATABASE_URL: url, TEST_DATABASE_URL: url, CORE_TEST_SCHEMA_PROFILE: "publication-candidate" }, stdio: "inherit",
      });
      child.once("error", reject);
      child.once("exit", (code) => done(code ?? 1));
    });
  } finally { await database.disconnect(); }
}
main().catch(() => { console.error("Publication compatibility runner failed"); process.exitCode = 1; });

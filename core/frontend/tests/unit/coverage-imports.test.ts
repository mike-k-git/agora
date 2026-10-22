import { test } from "node:test";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Keep every library module visible to Node's coverage collector.
 *
 * V8 only reports modules that execute. The directory is discovered at runtime,
 * so adding a library file makes it visible as 0% until a test executes it.
 */
const libraryRoot = new URL("../../src/lib/", import.meta.url);

test("all library modules are included in coverage", async () => {
  const files: string[] = [];

  async function collect(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await collect(path);
      else if (entry.isFile() && path.endsWith(".ts")) files.push(path);
    }
  }

  await collect(libraryRoot.pathname);
  files.sort();

  await Promise.all(
    files.map((file) => {
      const moduleName = relative(libraryRoot.pathname, file);
      assertModuleName(moduleName);
      return import(pathToFileURL(file).href);
    }),
  );
});

function assertModuleName(moduleName: string): void {
  if (!moduleName) throw new Error("Coverage discovered an unnamed library module.");
}

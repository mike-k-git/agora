import { registerHooks } from "node:module";
import { existsSync } from "node:fs";

/**
 * Resolves the `@/` alias so tests import the app's modules by the same
 * specifier the app uses.
 *
 * Node reads no `tsconfig.json`, so the path mapping has to exist somewhere at
 * runtime. This is that somewhere, and deliberately the whole of it: stripping
 * the types and tracking coverage Node does on its own once a specifier
 * resolves to a real file.
 *
 * It replaced `tsx`, which resolved the same aliases but transformed every file
 * through its own loader, and V8 then attributed no coverage to any of them — a
 * report of nothing, which looks exactly like a report of everything and is the
 * worst way for a threshold to pass.
 */
const SOURCE = new URL("../../src/", import.meta.url);
const NEXT_HEADERS = new URL("./next-headers.mjs", import.meta.url);
const NEXT_SERVER = new URL("./next-server.mjs", import.meta.url);

function fileFor(subpath) {
  for (const candidate of [
    `${subpath}.ts`,
    `${subpath}.tsx`,
    `${subpath}/index.ts`,
    subpath,
  ]) {
    const url = new URL(candidate, SOURCE);
    if (existsSync(url)) return url.href;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/headers") {
      return nextResolve(NEXT_HEADERS.href, context);
    }
    if (specifier === "next/server") {
      return nextResolve(NEXT_SERVER.href, context);
    }
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);

    const resolved = fileFor(specifier.slice(2));
    if (!resolved) throw new Error(`Cannot resolve "${specifier}" under src/`);

    return nextResolve(resolved, context);
  },
});

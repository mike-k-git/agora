// Shared helpers for the end-to-end flow tests. No dependencies: Node's fetch
// and node:test.
//
// Settings come from the file that `sh tests/e2e/stack.sh up` writes, or from the
// environment. The CA must be trusted before Node starts, so run the tests through
// `sh tests/e2e/run.sh`, which sets NODE_EXTRA_CA_CERTS.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CASES_FILE, readCases } from "./cases.mjs";

const stateFile =
  process.env.E2E_STATE ??
  join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "agora-e2e", "stack.env");

function loadState() {
  const values = {};
  for (const line of readFileSync(stateFile, "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return { ...values, ...process.env };
}

const config = loadState();
for (const key of ["E2E_BASE_URL", "E2E_FIXTURES", "E2E_RESULTS"]) {
  if (!config[key]) throw new Error(`${key} is not set; run the tests through: sh tests/e2e/run.sh`);
}

const CASES = readCases();

export const CORE = `${config.E2E_BASE_URL}/api/core`;
export const SITE = config.E2E_BASE_URL;

// Core's catch-all for an unregistered route (src/app.ts). A 404 with this
// detail means "not built"; any other 404 is a real answer from a built route.
const ROUTE_MISSING = "The requested route does not exist.";

// A hung service fails the check instead of hanging the run.
const HTTP_TIMEOUT_MS = 15_000;
const FIXTURE_TIMEOUT_MS = 60_000;

// Reports and test output never carry a credential (#267, condition c): the
// value of any JSON field whose name holds token, password or secret, Bearer
// values, JWTs and the password of a connection URL are replaced.
export function redact(text) {
  return String(text)
    .replace(/("[^"]*(?:token|password|secret)[^"]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"[redacted]"')
    .replace(/Bearer\s+[\w.~+/-]+=*/g, "Bearer [redacted]")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted]")
    .replace(/(\w+:\/\/[^:/\s@]+:)[^@\s]+@/g, "$1[redacted]@")
    .replace(/([?&#](?:invite|token)=)[^&#\s"'<>]+/gi, "$1[redacted]");
}

// What a failure message may say about a reply (#267, condition c): Core's
// error text, or only the field names of anything else, never their values.
export function summarize(raw, json) {
  if (raw === "") return "empty body";
  if (json === null) return `${raw.length} bytes, not JSON`;
  if (Array.isArray(json)) {
    const first = json.find((item) => item && typeof item === "object");
    return `[${json.length} items${first ? ` of {${Object.keys(first).join(", ")}}` : ""}]`;
  }
  if (typeof json !== "object") return `a JSON ${typeof json}`;
  if (typeof json.detail === "string") return `detail: ${redact(json.detail)}`;
  return `{${Object.keys(json).join(", ")}}`;
}

export async function http(base, method, path, { token, body, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const raw = await response.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    json = null;
  }
  // `text` only ever goes into failure messages, so it is a summary, not the body.
  return { status: response.status, body: json, text: summarize(raw, json), headers: response.headers };
}

// A route Core does not have: the check is BLOCKED, not FAIL (#267 statuses),
// so the report tells "not built" from "built but wrong".
export class NotBuilt extends Error {
  constructor(message) {
    super(`not built: ${message}`);
    this.name = "NotBuilt";
  }
}

export async function core(method, path, options) {
  const reply = await http(CORE, method, path, options);
  if (reply.status === 404 && reply.body?.detail === ROUTE_MISSING) {
    throw new NotBuilt(`${method} ${path.replace(/[0-9a-f-]{36}/g, "{id}")} (no such route in Core)`);
  }
  return reply;
}

export async function login(email, password) {
  const reply = await core("POST", "/auth/login", { body: { email, password } });
  if (reply.status !== 200) {
    throw new Error(`login of ${email} answered ${reply.status}: ${reply.text}`);
  }
  return reply.body;
}

// Fixed, readable emails: the database is reset before every check, so the
// same name always means the same record.
export const email = (label) => `e2e-${label}@example.test`;
export const PASSWORD = "e2e-password-123";

// Resets Core's database and writes the records a check starts from
// (tests/e2e/fixtures/fixture.ts). The superuser always exists.
export function given(spec = {}) {
  const run = spawnSync(
    "docker",
    [
      "exec", "-i", config.E2E_FIXTURES,
      // Loads DATABASE_URL and DEV_SUPERUSER_PASSWORD from the Vault agent's file
      "sh", "/usr/local/bin/with-secrets.sh",
      "pnpm", "--silent", "exec", "tsx", "e2e/fixture.ts",
    ],
    { input: JSON.stringify(spec), encoding: "utf8", timeout: FIXTURE_TIMEOUT_MS },
  );
  if (run.status !== 0) {
    const detail = (run.stderr || run.error?.message || "no output").trim().split("\n").pop();
    throw new SetupError(redact(detail).slice(0, 300));
  }
  return JSON.parse(run.stdout);
}

export class SetupError extends Error {
  constructor(message) {
    super(`setup failed: ${message}`);
    this.name = "SetupError";
  }
}

export function record(result) {
  const entry = { ...result, detail: redact(result.detail ?? "") };
  appendFileSync(config.E2E_RESULTS, `${JSON.stringify(entry)}\n`);
}

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

// The level B check of one case (`id`, e.g. "2.5"), on its own records: `spec`
// says what exists before it runs (see given), `fn` receives what the fixtures
// created. A failed setup or a route not built is BLOCKED, not FAIL: the
// assertion itself never ran.
export function check(id, spec, fn) {
  const known = CASES.get(id);
  if (!known) throw new Error(`case ${id} is not in ${CASES_FILE}; add it there first`);
  test(`${id}-B ${known.rule}`, async () => {
    let world;
    try {
      world = given(typeof spec === "function" ? spec() : spec);
    } catch (error) {
      record({ id, result: "BLOCKED", detail: firstLine(error) });
      throw error;
    }
    try {
      await fn(world);
      record({ id, result: "PASS", detail: "" });
    } catch (error) {
      record({ id, result: error instanceof NotBuilt ? "BLOCKED" : "FAIL", detail: firstLine(error) });
      throw error;
    }
  });
}

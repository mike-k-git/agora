import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { test } from "node:test";

async function reservePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "0.0.0.0", done));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, port: address.port };
}
function launch(port: number, overrides: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: resolve(__dirname, "../.."),
    env: {
      PATH: process.env.PATH, NODE_ENV: "test", PORT: String(port),
      DATABASE_URL: "postgresql://synthetic@127.0.0.1:1/unreachable",
      CORE_ACCESS_TOKEN_SECRET: "EzCXptP8M7Mw+Ae8pXXy4hpxsWsYmguKjhNOq6ELKkg=",
      REFRESH_CLEANUP_ENABLED: "false", ERASURE_DELIVERY_ENABLED: "false",
      SMTP_HOST: "synthetic.invalid", ...overrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const ready = Promise.withResolvers<void>();
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
    if (output.includes("Server listening at")) ready.resolve();
  };
  child.stdout.on("data", collect); child.stderr.on("data", collect);
  const exited = new Promise<number | null>((done, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => { ready.reject(new Error("Entrypoint exited before readiness")); done(code); });
  });
  // Also observe readiness rejection in the expected startup-failure case.
  void ready.promise.catch(() => {});
  return { child, ready: ready.promise, exited, output: () => output };
}

test("actual Core entrypoint handles SIGTERM, closes its listener and restarts on the same port", { timeout: 15000 }, async (t) => {
  const { server, port } = await reservePort();
  await new Promise<void>((done) => server.close(() => done()));
  for (let restart = 0; restart < 2; restart++) {
    const process = launch(port);
    t.signal.addEventListener("abort", () => process.child.kill("SIGKILL"), { once: true });
    try {
      await process.ready;
      const response = await fetch(`http://127.0.0.1:${port}/health`, { headers: { connection: "close" } });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      process.child.kill("SIGTERM");
      assert.equal(await process.exited, 0, process.output());
      assert.equal(process.output().split("Shutting down Core backend").length - 1, 1);
    } finally {
      if (process.child.exitCode === null && process.child.signalCode === null) process.child.kill("SIGKILL");
      await process.exited;
    }
  }
});

test("actual Core entrypoint cleans up and exits unsuccessfully when its port is occupied", { timeout: 15000 }, async (t) => {
  const { server, port } = await reservePort();
  const process = launch(port);
  t.signal.addEventListener("abort", () => process.child.kill("SIGKILL"), { once: true });
  try {
    assert.equal(await process.exited, 1, process.output());
    assert.ok(process.output().includes("Core application lifecycle failed"));
    assert.ok(process.output().includes("Core backend initialization failed"));
  } finally {
    if (process.child.exitCode === null && process.child.signalCode === null) process.child.kill("SIGKILL");
    await process.exited;
    await new Promise<void>((done) => server.close(() => done()));
  }
});


test("invalid enabled voting configuration exits before listening without leaking profile values", { timeout: 10000 }, async () => {
  const process = launch(0, { CORE_VOTING_ENABLED: "true", CORE_VOTING_PROFILE_JSON: "synthetic-private-profile",
    CORE_VOTING_RPC_URL: "http://rpc.invalid/", VMS_URL: "http://vms.invalid/",
    VMS_SERVICE_PRIVATE_KEY_BASE64: "synthetic-private-service", VMS_USER_PRIVATE_KEY_BASE64: "synthetic-private-user" });
  try {
    assert.equal(await process.exited, 1);
    assert.doesNotMatch(process.output(), /Server listening at|synthetic-private-/u);
  } finally { process.child.kill("SIGKILL"); }
});

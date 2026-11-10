import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { buildApp, type BuildAppOptions } from "../../src/app";
import { createVotingApplication } from "../../src/modules/motions/voting-application";
import { createAuthService } from "../../src/modules/auth/service";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createPasswordService } from "../../src/modules/auth/password";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { votingKeys, votingProfile } from "../helpers/voting-profile";
import { votingProvider } from "../helpers/voting-provider";

// Historical fixture is already due. This is not a fresh >=30-minute journey
// or live VMS/chain/browser acceptance, and does not weaken publication guards.
test("real Core entrypoint opt-in owns OPEN, cast/change/withdraw, SEAL, verified result and receipt", { timeout: 45_000 }, async (t) => {
  const userId = randomUUID(), foreignId = randomUUID(), motionId = randomUUID(), organizationId = randomUUID(), unitId = randomUUID();
  const keys = votingKeys(), secret = randomBytes(32), password = "synthetic-voting-password";
  const passwords = await createPasswordService();
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.createMany({ data: [userId, foreignId].map(id => ({ id, email: `${id}@example.test`, passwordHash: "temporary-synthetic" })) });
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: await passwords.hash(password) } });
    await prisma.organization.create({ data: { id: organizationId, name: "Activation fixture" } });
    await prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await prisma.membership.create({ data: { id: randomUUID(), userId, organizationId, unitId, type: "OWNER" } });
    await prisma.$executeRaw`INSERT INTO motions(id,organization_id,created_by_user_id,status,vote_type,passing_threshold,quorum_threshold,opens_at,closes_at)
      VALUES(${motionId}::uuid,${organizationId}::uuid,${userId}::uuid,'PUBLISHED','OWNER_VOTING',0.5,0.5,
      clock_timestamp()-interval '1 hour',clock_timestamp()+interval '12 seconds')`;
  });
  const provider = await votingProvider(motionId, unitId, userId, keys);
  const reservation = createServer();
  await new Promise<void>(done => reservation.listen(0, "0.0.0.0", done));
  const address = reservation.address(); assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(done => reservation.close(() => done()));
  const profile = votingProfile(); profile.cadenceMs = 100;
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: resolve(__dirname, "../.."), env: {
      PATH: process.env.PATH, NODE_ENV: "test", PORT: String(port), DATABASE_URL: publicationDatabaseUrl(database),
      CORE_ACCESS_TOKEN_SECRET: secret.toString("base64"), REFRESH_CLEANUP_ENABLED: "false", ERASURE_DELIVERY_ENABLED: "false",
      API_DOCUMENTATION_ENABLED: "true", SMTP_HOST: "synthetic.invalid", CORE_VOTING_ENABLED: "true",
      CORE_VOTING_PROFILE_JSON: JSON.stringify(profile), CORE_VOTING_RPC_URL: provider.rpcUrl,
      VMS_URL: provider.baseUrl, VMS_SERVICE_PRIVATE_KEY_BASE64: keys.serviceKeyBase64, VMS_USER_PRIVATE_KEY_BASE64: keys.userKeyBase64,
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", chunk => { logs += String(chunk); }); child.stderr.on("data", chunk => { logs += String(chunk); });
  const ended = new Promise<number | null>((done, reject) => { child.once("error", reject); child.once("exit", done); });
  t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
  const base = `http://127.0.0.1:${port}`;
  async function waitFor(check: () => Promise<boolean>, description: string, attempts = 400) {
    for (let i = 0; i < attempts; i++) {
      assert.equal(child.exitCode, null, "Core exited before completing activation fixture");
      if (await check()) return;
      await delay(50);
    }
    assert.fail(description);
  }
  try {
    await waitFor(async () => { try { return (await fetch(`${base}/health`, { signal: AbortSignal.timeout(300) })).ok; } catch { return false; } }, "Core listener did not start");
    await waitFor(async () => (await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status === "OPEN", "worker did not confirm OPEN");
    const login = await fetch(`${base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${userId}@example.test`, password }), signal: AbortSignal.timeout(2000) });
    assert.equal(login.status, 200);
    const token = (await login.json() as { accessToken: string }).accessToken;
    const foreign = await createAccessTokenService(secret).issue(foreignId);
    async function request(method: string, path: string, payload?: object, credential = token) {
      return fetch(base + path, { method, headers: { authorization: `Bearer ${credential}`, ...(payload ? { "content-type": "application/json" } : {}) },
        ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(2000) });
    }
    const path = `/motions/${motionId}`;
    assert.equal((await request("POST", `${path}/ballots`, { unitId, choice: "yes" }, foreign)).status, 403);
    for (const choice of ["yes", "no"] as const) {
      const response = await request("POST", `${path}/ballots`, { unitId, choice });
      assert.deepEqual(provider.errors, []);
      assert.equal(response.status, 201);
    }
    const withdrawn = await request("DELETE", `${path}/ballots/${unitId}`);
    assert.equal(withdrawn.status, 204); assert.equal(await withdrawn.text(), "");
    assert.equal((await request("POST", `${path}/ballots`, { unitId, choice: "yes" })).status, 201);
    await waitFor(async () => (await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status === "CLOSED_YES", "worker did not seal and finalize the verified aggregate");
    const result = await request("GET", `${path}/result`);
    assert.equal(result.status, 200); assert.equal(result.headers.get("cache-control"), "private, no-store");
    assert.equal((await result.json() as { outcome: string }).outcome, "passed");
    const discovery = await request("GET", `${path}/receipt-units`);
    assert.equal(discovery.status, 200); assert.deepEqual(await discovery.json(), { unitIds: [unitId] });
    assert.equal((await request("GET", `${path}/receipt/${unitId}`, undefined, foreign)).status, 403);
    const hold = provider.holdReceipt();
    const downloading = request("GET", `${path}/receipt/${unitId}`);
    await hold.entered;
    child.kill("SIGTERM");
    await delay(50);
    assert.equal(child.exitCode, null, "shutdown released the pool/HTTP request before admitted receipt work settled");
    hold.release();
    const receipt = await downloading;
    assert.equal(receipt.status, 200);
    const envelope = await receipt.json() as { receipt: { unit_id: string } };
    assert.deepEqual(Object.keys(envelope).sort(), ["anchored_tx", "chain_id", "contract", "receipt", "writer"]);
    assert.equal(envelope.receipt.unit_id, unitId);
    assert.deepEqual(provider.errors, []);
    assert.deepEqual(provider.events.slice(0, 5), ["open", "cast-yes", "cast-no", "withdraw", "cast-yes"]);
    assert.equal(provider.events.filter(event => event === "seal").length, 1);
    assert.equal(await database.prisma.motionDecisionAggregate.count({ where: { motionId } }), 1);
    assert.equal(await ended, 0);
    const records = logs.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line) as Record<string, unknown>);
    for (const operation of ["open", "seal_prepare", "seal"]) {
      const record = records.find(row => row.msg === "Voting provider operation settled" && row.operation === operation);
      assert.ok(record); assert.equal(record.motionId, motionId);
      assert.ok(typeof record.elapsedMs === "number" && record.elapsedMs >= 0);
    }
    for (const privateValue of [keys.serviceKeyBase64, keys.userKeyBase64, token, provider.salt, "synthetic-private-rpc", `${userId}@example.test`]) {
      assert.equal(logs.includes(privateValue), false, "private activation data reached process diagnostics");
    }
    // The same real database/evidence now exercises a service-signing stop race
    // in-process. No injected authorizer or replacement transport is used.
    const auth = createAuthService({ repository: createAuthRepository(database.prisma), passwords,
      accessTokens: createAccessTokenService(secret), refreshCredentials: createRefreshCredentialService() });
    const unused = new Proxy({}, { get() { return () => { throw new Error("Unexpected service call"); }; } });
    const app = buildApp({ auth, organizations: unused, invitations: unused, memberships: unused,
      organizationRequests: unused, database, logger: false } as unknown as BuildAppOptions);
    const inProcessProfile = { ...profile, cadenceMs: 60_000 };
    const owner = createVotingApplication(app, auth, database.prisma, { enabled: true,
      profileJson: JSON.stringify(inProcessProfile), vmsUrl: provider.baseUrl, rpcUrl: provider.rpcUrl,
      serviceKeyBase64: keys.serviceKeyBase64, userKeyBase64: keys.userKeyBase64,
      lifecycleTimeouts: { lockTimeoutMs: 100, statementTimeoutMs: 200 } })!;
    const signing = Promise.withResolvers<void>(), signature = Promise.withResolvers<ArrayBuffer>();
    const originalSign = crypto.subtle.sign;
    let pending: Promise<{ statusCode: number }> | undefined;
    try {
      owner.start();
      const before = provider.seen.filter(url => url.endsWith(`/receipt/${unitId}`)).length;
      crypto.subtle.sign = async (algorithm, key, data) => {
        const name = typeof algorithm === "string" ? algorithm : algorithm.name;
        if (name === "ECDSA") { signing.resolve(); return signature.promise; }
        return originalSign.call(crypto.subtle, algorithm, key, data);
      };
      pending = Promise.resolve(app.inject({ url: `${path}/receipt/${unitId}`, headers: { authorization: `Bearer ${token}` } }));
      // inject is lazy/thenable; publish its completion before awaiting the gate.
      const response = pending;
      await signing.promise;
      await owner.stop();
      signature.resolve(new ArrayBuffer(64));
      assert.equal((await response).statusCode, 503);
      assert.equal(provider.seen.filter(url => url.endsWith(`/receipt/${unitId}`)).length, before,
        "a service request was sent after shutdown arrived during signing");
      assert.deepEqual(provider.errors, []);
    } finally {
      crypto.subtle.sign = originalSign; signature.resolve(new ArrayBuffer(64));
      if (pending) await pending;
      await owner.drain(); await app.close();
    }

  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await ended; await provider.close(); await database.disconnect();
  }
});

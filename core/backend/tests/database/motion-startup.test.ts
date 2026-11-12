import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { createPasswordService } from "../../src/modules/auth/password";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

test("Core entry point serves draft, publication and notification routes without starting voting", { timeout: 30_000 }, async () => {
  const database = await createPublicationTestDatabase();
  const reservation = createServer();
  let child: ReturnType<typeof spawn> | undefined;
  let ended: Promise<number | null> | undefined;
  try {
    const admin = randomUUID(), organization = randomUUID();
    const password = "synthetic-startup-password";
    const passwords = await createPasswordService();
    await database.prisma.user.create({ data: {
      id: admin, email: `${admin}@example.test`, passwordHash: await passwords.hash(password),
    } });
    await database.prisma.organization.create({ data: { id: organization, name: "Startup fixture" } });
    await database.prisma.organizationAdmin.create({ data: {
      id: randomUUID(), organizationId: organization, userId: admin,
    } });
    const unitId = randomUUID(), membershipId = randomUUID();
    await database.prisma.unit.create({ data: { id: unitId, organizationId: organization, number: "1" } });
    await database.prisma.membership.create({ data: {
      id: membershipId, userId: admin, organizationId: organization, unitId, type: "OWNER",
    } });
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const address = reservation.address();
    assert.ok(address && typeof address !== "string");
    const port = address.port;
    await new Promise<void>((done, reject) => reservation.close((error) => error ? reject(error) : done()));

    // Execute the real owner, not a test that registers the plugins itself.
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: resolve(__dirname, "../.."),
      env: {
        ...process.env, NODE_ENV: "test", PORT: String(port),
        DATABASE_URL: publicationDatabaseUrl(database),
        CORE_ACCESS_TOKEN_SECRET: randomBytes(32).toString("base64"),
        REFRESH_CLEANUP_ENABLED: "false", ERASURE_DELIVERY_ENABLED: "false",
        CORE_VOTING_ENABLED: "false",
        API_DOCUMENTATION_ENABLED: "true", SUPERUSER_USER_IDS: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    // Drain diagnostics without copying credentials, request bodies or raw errors
    // into test output. A startup failure reports only its exit status below.
    child.stdout?.resume(); child.stderr?.resume();
    ended = new Promise((done, reject) => {
      child!.once("error", reject);
      child!.once("exit", (code) => done(code));
    });
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      assert.equal(child.exitCode, null, "Core exited before serving HTTP");
      try { ready = (await fetch(`${base}/health`, { signal: AbortSignal.timeout(300) })).ok; }
      catch { /* The listener is not open yet. */ }
      if (ready) break;
      await delay(25);
    }
    assert.ok(ready, "Core did not become ready");
    const login = await fetch(`${base}/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `${admin}@example.test`, password }),
    });
    assert.equal(login.status, 200);
    const token = (await login.json() as { accessToken: string }).accessToken;
    assert.equal(typeof token, "string");
    async function request(method: string, path: string, body?: object) {
      return fetch(`${base}${path}`, {
        method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(2_000),
      });
    }
    const opensAt = new Date(Date.now() + 3_600_000);
    const created = await request("POST", "/motions", {
      organizationId: organization, title: "Startup draft", description: "YES changes; NO retains.",
      voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000",
      opensAt: opensAt.toISOString(), closesAt: new Date(opensAt.getTime() + 1_800_000).toISOString(),
    });
    assert.equal(created.status, 201);
    const motion = await created.json() as { id: string };
    const path = `/motions/${motion.id}`;
    assert.equal((await request("PATCH", path, { title: "Startup edit" })).status, 200);
    const published = await request("POST", `${path}/publish`, {});
    assert.equal(published.status, 200);
    const metadata = await published.json();
    assert.deepEqual(await (await request("POST", `${path}/publish`, {})).json(), metadata);
    const read = await request("GET", path);
    assert.equal(read.headers.get("cache-control"), "no-store");
    assert.deepEqual(await read.json(), metadata);
    const page = await request("GET", `/motions?organizationId=${organization}&scope=active`);
    assert.equal(page.status, 200);
    assert.deepEqual((await page.json() as { items: unknown[] }).items, [metadata]);
    const anonymous = await fetch(`${base}/notifications`);
    assert.equal(anonymous.status, 401);
    const notices = await request("GET", "/notifications");
    assert.equal(notices.status, 200);
    assert.equal(notices.headers.get("cache-control"), "private, no-store");
    const { items, nextCursor } = await notices.json() as {
      items: Array<{ id: string; motionId: string; motionTitle: string; membershipId: string; readAt: string | null }>;
      nextCursor: string | null;
    };
    assert.equal(nextCursor, null);
    assert.equal(items.length, 1);
    const [notice] = items;
    assert.equal(notice.motionId, motion.id);
    assert.equal(notice.motionTitle, "Startup edit");
    assert.equal(notice.membershipId, membershipId);
    assert.equal(notice.readAt, null);
    const marked = await request("POST", "/notifications/read", { notificationIds: [notice.id] });
    assert.equal(marked.status, 204);
    assert.equal(await marked.text(), "");
    const reread = await request("GET", "/notifications");
    assert.equal(reread.status, 200);
    assert.match((await reread.json() as { items: Array<{ readAt: string }> }).items[0].readAt, /Z$/u);
    for (const suffix of ["ballots", "seal", "cancel"]) {
      assert.equal((await request("POST", `${path}/${suffix}`, {})).status, 404);
    }
    assert.equal(await database.prisma.motion.count(), 1);
    assert.equal(await database.prisma.motionStatusTransition.count(), 1);
    assert.equal(await database.prisma.motionRosterSnapshot.count(), 0);
    assert.equal(await database.prisma.motionCommand.count(), 0);
    child.kill("SIGTERM");
    assert.equal(await Promise.race([ended, delay(3_000).then(() => "timeout")]), 0);
  } finally {
    if (reservation.listening) reservation.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL"); await ended;
    }
    await database.disconnect();
  }
});

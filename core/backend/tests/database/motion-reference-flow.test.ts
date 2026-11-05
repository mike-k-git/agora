import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";

import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { Pool } from "pg";
import { buildApp, type BuildAppOptions } from "../../src/app";
import { createMotionServices } from "../../src/modules/motions/setup";
import { DEFAULT_USER_LIFECYCLE_TIMEOUTS, type UserLifecycleTimeouts } from "../../src/modules/auth/user-lifecycle";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { createMotionReferenceConsumer, type ReferenceTransport } from "../helpers/motion-reference-consumer";

async function fixture(run: (f: {
  database: Awaited<ReturnType<typeof createPublicationTestDatabase>>;
  organization: string; admin: string; transport: ReferenceTransport;
  memberTransport: ReferenceTransport; app: ReturnType<typeof buildApp>;
}) => Promise<void>, lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS) {
  const database = await createPublicationTestDatabase();
  const passwords = await createPasswordService(), secret = "synthetic-reference-password";
  const hash = await passwords.hash(secret);
  const [admin, member, organization, unit] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];
  const auth = createAuthService({ repository: createAuthRepository(database.prisma), passwords,
    accessTokens: createAccessTokenService(randomBytes(32)), refreshCredentials: createRefreshCredentialService() });
  function unused<T extends object>(): T {
    return new Proxy({}, { get() { return () => { throw new Error("Unexpected unrelated reference-flow service"); }; } }) as T;
  }
  // Same service factory and buildApp registration path as index.ts. No plugin
  // is registered by the test; authentication, persistence and SQL guards are real.
  const app = buildApp({
    auth, database, ...createMotionServices(database.prisma, lifecycleTimeouts),
    organizations: unused<BuildAppOptions["organizations"]>(),
    invitations: unused<BuildAppOptions["invitations"]>(),
    memberships: unused<BuildAppOptions["memberships"]>(),
    organizationRequests: unused<BuildAppOptions["organizationRequests"]>(),
    documentationEnabled: true, logger: false,
  });
  try {
    for (const id of [admin, member]) await database.prisma.user.create({ data: { id, email: `${id}@example.test`, passwordHash: hash } });
    await database.prisma.organization.create({ data: { id: organization, name: "Reference flow" } });
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId: organization, userId: admin } });
    await database.prisma.unit.create({ data: { id: unit, organizationId: organization, number: "1" } });
    await database.prisma.membership.create({ data: { id: randomUUID(), organizationId: organization, unitId: unit, userId: member, type: "OWNER" } });
    async function login(id: string): Promise<ReferenceTransport> {
      const response = await app.inject({ method: "POST", url: "/auth/login", payload: { email: `${id}@example.test`, password: secret } });
      assert.equal(response.statusCode, 200);
      const token = response.json().accessToken;
      assert.equal(typeof token, "string");
      return async (method, url, payload) => {
        const r = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
        return { status: r.statusCode, body: r.json(), noStore: r.headers["cache-control"] === "no-store" };
      };
    }
    await run({ database, organization, admin, app, transport: await login(admin), memberTransport: await login(member) });
  } finally { await app.close(); await database.disconnect(); }
}

function draft(organizationId: string) {
  const opensAt = new Date(Date.now() + 3_600_000);
  return { organizationId, title: "Reference draft", description: "YES approves; NO retains the current situation.",
    voteType: "OWNER_VOTING", quorumThreshold: "0.5000", passingThreshold: "0.5000",
    opensAt: opensAt.toISOString(), closesAt: new Date(opensAt.getTime() + 1_800_000).toISOString() };
}
const keys = ["id", "organizationId", "title", "description", "status", "voteType", "quorumThreshold", "passingThreshold", "opensAt", "closesAt", "createdAt", "updatedAt", "publishedAt"].sort();
function metadata(body: unknown): Record<string, string | null> & { id: string; opensAt: string; title: string } {
  assert.ok(body && typeof body === "object");
  assert.deepEqual(Object.keys(body).sort(), keys);
  return body as Record<string, string | null> & { id: string; opensAt: string; title: string };
}

test("reference flow F1/F2/F5/F7/F8: real login, create/save/read/publish/replay share metadata without voting artifacts", async () => {
  await fixture(async ({ database, organization, transport }) => {
    const created = await transport("POST", "/motions", draft(organization));
    assert.equal(created.status, 201); assert.equal(created.noStore, true);
    const row = metadata(created.body), path = `/motions/${row.id}`;
    assert.equal(row.publishedAt, null); assert.equal(row.status, "DRAFT");
    const saved = await transport("PATCH", path, { title: "Saved title" });
    assert.equal(saved.status, 200);
    const updated = metadata(saved.body);
    assert.equal(updated.opensAt, row.opensAt); assert.equal(updated.passingThreshold, "0.5000");
    const noop = await transport("PATCH", path, { title: updated.title });
    assert.deepEqual(noop.body, updated);
    for (const payload of [{ status: "OPEN" }, { closesAt: new Date(Date.parse(row.opensAt) + 1_799_999).toISOString() }]) {
      assert.equal((await transport("PATCH", path, payload)).status, 400);
    }
    assert.deepEqual((await transport("GET", path)).body, updated);
    assert.equal((await transport("POST", `${path}/publish`, { status: "OPEN" })).status, 400);
    const published = await transport("POST", `${path}/publish`, {});
    assert.equal(published.status, 200); assert.equal(published.noStore, true);
    const publishedRow = metadata(published.body);
    assert.equal(publishedRow.status, "PUBLISHED"); assert.equal(typeof publishedRow.publishedAt, "string");
    assert.deepEqual((await transport("POST", `${path}/publish`, {})).body, publishedRow);
    assert.equal((await transport("PATCH", path, { title: "Too late" })).status, 409);
    assert.deepEqual((await transport("GET", path)).body, publishedRow);
    assert.equal(await database.prisma.motionRosterSnapshot.count(), 0);
    assert.equal(await database.prisma.motionCommand.count(), 0);
    assert.equal(await database.prisma.notification.count(), 1);
    assert.equal(await database.prisma.motionStatusTransition.count(), 1);
  });
});

test("reference flow F3/F4: partial editors preserve disjoint saves; pages consume every continuation and reset context", async () => {
  await fixture(async ({ organization, transport, memberTransport }) => {
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) ids.push(metadata((await transport("POST", "/motions", draft(organization))).body).id);
    const path = `/motions/${ids[0]}`;
    const responses = await Promise.all([transport("PATCH", path, { title: "Concurrent title" }), transport("PATCH", path, { description: "Concurrent description" })]);
    assert.deepEqual(responses.map((r) => r.status), [200, 200]);
    const current = metadata((await transport("GET", path)).body);
    assert.equal(current.title, "Concurrent title"); assert.equal(current.description, "Concurrent description");
    for (const title of ["First overlapping save", "Last overlapping save"]) assert.equal((await transport("PATCH", path, { title })).status, 200);
    assert.equal(metadata((await transport("GET", path)).body).title, "Last overlapping save");
    const consumer = createMotionReferenceConsumer(transport), seen: string[] = [];
    let cursor: string | null = null, firstCursor: string | null = null;
    do {
      const response = await consumer.page(organization, "drafts", cursor, 2);
      assert.equal(response.status, 200); assert.equal(response.noStore, true);
      const page = response.body as { items: unknown[]; nextCursor: string | null };
      assert.deepEqual(Object.keys(page).sort(), ["items", "nextCursor"]);
      seen.push(...page.items.map((item) => metadata(item).id));
      cursor = page.nextCursor; firstCursor ??= cursor;
    } while (cursor !== null);
    assert.deepEqual(seen, ids.sort()); assert.ok(firstCursor);
    assert.equal((await consumer.page(organization, "active", firstCursor, 2)).status, 400);
    assert.deepEqual((await consumer.page(organization, "active")).body, { items: [], nextCursor: null });
    assert.notEqual((await createMotionReferenceConsumer(memberTransport).page(organization, "drafts", firstCursor, 2)).status, 200);
  });
});

for (const stage of ["before", "after"] as const) {
  test(`reference flow F9/F10: response lost ${stage} mutation dispatch never auto-replays; read-back is not attribution`, async () => {
    await fixture(async ({ database, organization, transport }) => {
      const row = metadata((await transport("POST", "/motions", draft(organization))).body);
      const path = `/motions/${row.id}`;
      for (const [method, target, payload] of [["PATCH", path, { title: "Possibly saved" }], ["POST", `${path}/publish`, {}]] as const) {
        const calls: string[] = [];
        const consumer = createMotionReferenceConsumer(async (m, p, b) => {
          calls.push(m);
          if (m === "GET") return transport(m, p, b);
          if (stage === "after") assert.equal((await transport(m, p, b)).status, 200);
          throw new Error("Synthetic transport loss");
        });
        const observation = await consumer.mutate(method, target, payload, row.id);
        assert.equal(observation.kind, "uncertain");
        if (observation.kind !== "uncertain") throw new Error("Expected uncertainty");
        assert.equal(observation.motionId, row.id); assert.equal(observation.readBack?.status, 200);
        assert.deepEqual(calls, [method, "GET"]);
        const read = metadata(observation.readBack!.body);
        assert.equal(read.title, stage === "after" ? "Possibly saved" : row.title);
        assert.equal(read.status, stage === "after" && method === "POST" ? "PUBLISHED" : "DRAFT");
      }
      let posts = 0;
      const create = createMotionReferenceConsumer(async (m, p, b) => {
        assert.equal(m, "POST"); posts++;
        if (stage === "after") assert.equal((await transport(m, p, b)).status, 201);
        throw new Error("Create response lost before client knows ID");
      });
      assert.deepEqual(await create.mutate("POST", "/motions", draft(organization), null), { kind: "uncertain", motionId: null, readBack: null });
      assert.equal(posts, 1);
      assert.equal(await database.prisma.motion.count(), stage === "after" ? 2 : 1);
    });
  });
}

test("reference flow F6/F9/F11 subset: current authority, 404 privacy and failed reconciliation stay honest", async () => {
  await fixture(async ({ database, organization, admin, transport, memberTransport }) => {
    const row = metadata((await transport("POST", "/motions", draft(organization))).body), path = `/motions/${row.id}`;
    assert.equal((await memberTransport("GET", path)).status, 404);
    assert.deepEqual(await memberTransport("POST", `${path}/publish`, {}), await memberTransport("POST", `/motions/${randomUUID()}/publish`, {}));
    let mutations = 0, reads = 0;
    const consumer = createMotionReferenceConsumer(async (method) => {
      if (method === "GET") { reads++; throw new Error("Read unavailable"); }
      mutations++; throw new Error("Mutation outcome unknown");
    });
    assert.deepEqual(await consumer.mutate("POST", `${path}/publish`, {}, row.id), { kind: "uncertain", motionId: row.id, readBack: null });
    assert.equal(mutations, 1); assert.equal(reads, 1);
    // Explicit refusal is a response, never a transport exception or replay cue.
    for (const status of [400, 401, 404, 409, 503, 500]) {
      let calls = 0;
      const refusal = createMotionReferenceConsumer(async () => { calls++; return { status, body: { detail: "Sanitised refusal" }, noStore: true }; });
      const observed = await refusal.mutate("POST", `${path}/publish`, {}, row.id);
      assert.equal(observed.kind, "response"); assert.equal(calls, 1);
    }
    // Real active-account check with a previously valid token; no invented identity.
    await database.prisma.user.update({ where: { id: admin }, data: { email: null, passwordHash: null } });
    assert.equal((await transport("GET", path)).status, 401);
  });
});

test("app motion wiring exposes accepted metadata/publication operations only, with existing authentication", async () => {
  await fixture(async ({ app, database, organization, transport }) => {
    const document = (await app.inject({ method: "GET", url: "/documentation/json" })).json();
    const expected = {
      "/motions": ["get", "post"],
      "/motions/{motionId}": ["get", "patch"],
      "/motions/{motionId}/publish": ["post"],
    };
    assert.deepEqual(Object.keys(document.paths).filter((path) => path.startsWith("/motions")).sort(), Object.keys(expected).sort());
    for (const [path, methods] of Object.entries(expected)) {
      assert.deepEqual(Object.keys(document.paths[path]).sort(), methods);
      for (const method of methods) {
        assert.deepEqual(document.paths[path][method].security, [{ CoreAccessToken: [] }]);
      }
    }
    const motion = metadata((await transport("POST", "/motions", draft(organization))).body);
    for (const request of [
      { method: "GET" as const, url: `/motions?organizationId=${organization}` },
      { method: "GET" as const, url: `/motions/${motion.id}` },
      { method: "POST" as const, url: "/motions", payload: draft(organization) },
      { method: "PATCH" as const, url: `/motions/${motion.id}`, payload: { title: "Unauthorized" } },
      { method: "POST" as const, url: `/motions/${motion.id}/publish`, payload: {} },
    ]) {
      const response = await app.inject(request);
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.json(), { detail: "Not authenticated." });
      assert.equal(response.headers["cache-control"], "no-store");
    }
    // The old BFF create/list shapes still fail clearly; registration cannot
    // silently select an organization, invent a threshold or publish on create.
    const { passingThreshold: _passing, organizationId: _org, voteType: _vote, ...rest } = draft(organization);
    assert.equal((await transport("POST", "/motions", {
      ...rest, orgId: organization, motionType: "OWNER_VOTING", quorumThreshold: 50,
      amendment: null, publish: true,
    })).status, 400);
    assert.equal((await transport("GET", "/motions?scope=active")).status, 400);
    for (const suffix of ["vote", "ballots", "seal", "cancel"]) {
      const response = await transport("POST", `/motions/${motion.id}/${suffix}`, {});
      assert.equal(response.status, 404);
      assert.deepEqual(response.body, { detail: "The requested route does not exist." });
    }
    for (const suffix of ["result", "receipt"]) {
      assert.equal((await transport("GET", `/motions/${motion.id}/${suffix}`)).status, 404);
    }
    assert.equal(await database.prisma.motion.count(), 1);
    assert.equal(await database.prisma.motionRosterSnapshot.count(), 0);
    assert.equal(await database.prisma.motionCommand.count(), 0);
    assert.equal(await database.prisma.notification.count(), 0);
  });
});

test("app motion services use configured DB bounds for both draft edits and publication", async () => {
  await fixture(async ({ database, organization, transport }) => {
    const motion = metadata((await transport("POST", "/motions", draft(organization))).body);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
    const blocker = await pool.connect(), pending: Array<ReturnType<ReferenceTransport>> = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [motion.id]);
      for (const [method, path, body] of [
        ["PATCH", `/motions/${motion.id}`, { title: "Blocked edit" }],
        ["POST", `/motions/${motion.id}/publish`, {}],
      ] as const) {
        const running = transport(method, path, body); pending.push(running);
        let timer: NodeJS.Timeout | undefined;
        try {
          const response = await Promise.race([
            running,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error("Configured motion lock limit was not applied before release")), 1000);
            }),
          ]);
          assert.equal(response.status, 503); assert.equal(response.noStore, true);
          assert.deepEqual(response.body, { detail: "The request could not be completed. Please retry." });
        } finally { if (timer) clearTimeout(timer); }
      }
      // Keep the blocker held through these observations: neither request was
      // released by the test to make a 503 possible.
      assert.equal(metadata((await transport("GET", `/motions/${motion.id}`)).body).title, motion.title);
      assert.equal(await database.prisma.notification.count(), 0);
      assert.equal(await database.prisma.motionStatusTransition.count(), 0);
    } finally {
      await blocker.query("ROLLBACK"); blocker.release();
      await Promise.allSettled(pending); await pool.end();
    }
  }, { lockTimeoutMs: 40, statementTimeoutMs: 150 });
});

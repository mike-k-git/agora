import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import type { AuthService } from "../../src/modules/auth/service";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import type { MotionCatalogRecord, MotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { MotionDraftConflictError } from "../../src/modules/motions/catalog-repository";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";

const now = new Date("2026-10-06T12:00:00.000Z");
const adminId = randomUUID(), memberId = randomUUID(), strangerId = randomUUID(), organizationId = randomUUID();
const visibleUsers = new Set<string>([adminId, memberId]);
const knownUsers = new Set<string>([adminId, memberId, strangerId]);
const input = {
  organizationId, title: "Install a bike rack", description: "YES approves installation; NO leaves the courtyard unchanged.",
  voteType: "OWNER_VOTING", quorumThreshold: "0.5000", passingThreshold: "0.6600",
  opensAt: "2026-11-01T12:00:00.000Z", closesAt: "2026-11-03T12:00:00.000Z",
};

function record(overrides: Partial<MotionCatalogRecord> = {}): MotionCatalogRecord {
  return {
    id: randomUUID(), ...input, status: "DRAFT", voteType: "OWNER_VOTING",
    quorumThreshold: new Prisma.Decimal(input.quorumThreshold), passingThreshold: new Prisma.Decimal(input.passingThreshold),
    opensAt: new Date(input.opensAt), closesAt: new Date(input.closesAt),
    createdByUserId: adminId, createdAt: now, updatedAt: now, statusTransitions: [], ...overrides,
  };
}

async function withApp(callback: (context: {
  app: ReturnType<typeof buildMotionCatalogTestApp>;
  repository: MotionCatalogRepository;
  rows: MotionCatalogRecord[];
  calls: Array<{ method: string; args: unknown[] }>;
  headers(userId?: string): Promise<{ authorization: string }>;
}) => Promise<void>, options: { registered?: boolean; documentationEnabled?: boolean } = {}): Promise<void> {
  const rows: MotionCatalogRecord[] = [];
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const repository: MotionCatalogRepository = {
    async createDraft(actor, fields) {
      calls.push({ method: "create", args: [actor, fields] });
      if (actor !== adminId || fields.organizationId !== organizationId) return null;
      const created = record({ ...fields, createdByUserId: actor,
        quorumThreshold: new Prisma.Decimal(fields.quorumThreshold), passingThreshold: new Prisma.Decimal(fields.passingThreshold) });
      rows.push(created); return created;
    },
    async listVisible(actor, org, query = {}) {
      calls.push({ method: "list", args: [actor, org, query] });
      if (!visibleUsers.has(actor) || org !== organizationId) return null;
      return rows.filter((row) => row.organizationId === org &&
        (actor === adminId || !["DRAFT", "IN_PROGRESS"].includes(row.status ?? "")) &&
         (query.statuses === undefined || query.statuses.includes(row.status!)) &&
         (query.afterId === undefined || row.id > query.afterId))
         .sort((a, b) => a.id.localeCompare(b.id)).slice(0, (query.limit ?? 50) + (query.includeNext ? 1 : 0));
    },
    async updateDraft(actor, motionId, patch) {
      calls.push({ method: "update", args: [actor, motionId, patch] });
      const current = rows.find((row) => row.id === motionId && row.organizationId === organizationId);
      if (!current || actor !== adminId) return null;
      if (current.status !== "DRAFT") throw new MotionDraftConflictError();
      Object.assign(current, patch);
      for (const key of ["opensAt", "closesAt"] as const) if (typeof patch[key] === "string") current[key] = new Date(patch[key]);
      for (const key of ["quorumThreshold", "passingThreshold"] as const) if (patch[key] !== undefined) current[key] = new Prisma.Decimal(patch[key]);
      return current;
    },
    async findVisible(actor, motionId) {
      calls.push({ method: "get", args: [actor, motionId] });
      return rows.find((row) => row.id === motionId && row.organizationId === organizationId &&
        visibleUsers.has(actor) && (actor === adminId || !["DRAFT", "IN_PROGRESS"].includes(row.status ?? ""))) ?? null;
    },
  };
  const accessTokens = createAccessTokenService(randomBytes(32));
  const unused = async (): Promise<never> => { throw new Error("Unexpected auth operation in motion catalog test"); };
  const auth: AuthService = {
    async updateCurrentUser() { throw new Error("Not used by this test"); },
    register: unused, login: unused, refresh: unused, logout: unused, eraseAccount: unused,
    verifyAccessToken: accessTokens.verify,
    async getCurrentUser(id) {
      return knownUsers.has(id)
        ? { id, name: null, firstName: null, lastName: null, email: "catalog@example.test", organizations: [] } : null;
    },
  };
  const app = buildMotionCatalogTestApp(auth, repository, options);
  await app.ready();
  try {
    await callback({ app, repository, rows, calls, headers: async (userId = adminId) => ({ authorization: `Bearer ${await accessTokens.issue(userId)}` }) });
  } finally { await app.close(); }
}

test("motion POST/PATCH reject embedded NUL before repository access, without echoing invalid text", async () => {
  await withApp(async ({ app, calls, headers }) => {
    for (const field of ["title", "description"] as const) for (const value of ["\u0000private", "private\u0000text", "private\u0000"]) {
      for (const method of ["POST", "PATCH"] as const) {
        const response = await app.inject({ method, url: method === "POST" ? "/motions" : `/motions/${randomUUID()}`,
          headers: await headers(), payload: method === "POST" ? { ...input, [field]: value } : { [field]: value } });
        assert.equal(response.statusCode, 400);
        assert.deepEqual(Object.keys(response.json()), ["detail"]);
        assert.ok(!response.body.includes("private"));
        assert.equal(response.headers["cache-control"], "no-store");
      }
    }
    assert.equal(calls.length, 0);
  });
});

test("candidate motion routes are absent from normal application composition and its OpenAPI", async () => {
  await withApp(async ({ app, calls, headers }) => {
    const response = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}`, headers: await headers() });
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().detail, "The requested route does not exist.");
    const document = (await app.inject({ method: "GET", url: "/documentation/json" })).json();
    assert.equal(document.paths["/motions"], undefined);
    assert.equal(document.paths["/motions/{motionId}"], undefined);
    assert.equal((await app.inject({ method: "PATCH", url: `/motions/${randomUUID()}`, headers: await headers(), payload: { title: "Not active" } })).statusCode, 404);
    assert.equal(calls.length, 0);
  }, { registered: false, documentationEnabled: true });
});

test("candidate motion routes require a valid bearer and an active account", async () => {
  await withApp(async ({ app, calls, headers }) => {
    for (const request of [
      { method: "POST" as const, url: "/motions", payload: input },
      { method: "GET" as const, url: `/motions?organizationId=${organizationId}` },
      { method: "GET" as const, url: `/motions/${randomUUID()}` },
      { method: "PATCH" as const, url: `/motions/${randomUUID()}`, payload: { title: "Changed" } },
    ]) {
      for (const authorization of [undefined, "Bearer invalid", (await headers(randomUUID())).authorization]) {
        const response = await app.inject({ ...request, headers: authorization ? { authorization } : {} });
        assert.equal(response.statusCode, 401);
        assert.equal(response.json().detail, "Not authenticated.");
        assert.match(String(response.headers["www-authenticate"]), /^Bearer realm="agora-core"/u);
        assert.equal(response.headers["cache-control"], "no-store");
      }
    }
    assert.equal(calls.length, 0);
  });
});

test("draft HTTP creation preserves ratios and UTC metadata and does not expose the audit actor", async () => {
  await withApp(async ({ app, rows, calls, headers }) => {
    const response = await app.inject({ method: "POST", url: "/motions", headers: await headers(), payload: { ...input, title: ` ${input.title} ` } });
    assert.equal(response.statusCode, 201);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json(), { ...input, id: rows[0]!.id, status: "DRAFT", createdAt: now.toISOString(), updatedAt: now.toISOString(), publishedAt: null });
    assert.equal(calls[0]!.args[0], adminId);
    assert.ok((calls[0]!.args[1] as { opensAt: unknown }).opensAt instanceof Date);
    assert.equal(JSON.stringify(response.json()).includes(adminId), false);
    const detail = await app.inject({ method: "GET", url: `/motions/${rows[0]!.id}`, headers: await headers() });
    assert.deepEqual(detail.json(), response.json());
  });
});

test("draft HTTP rejects legacy aliases, server fields, profiles and ambiguous input before any write", async () => {
  await withApp(async ({ app, rows, calls, headers }) => {
    for (const invalid of [
      { ...input, passingThreshold: "50" }, { ...input, passingThreshold: "0.66667" },
      { ...input, passingThreshold: "0.0000" }, { ...input, quorumThreshold: 50 },
      { ...input, organizationId: "not-an-id" }, { ...input, title: " " }, { ...input, description: " " },
      { ...input, opensAt: "2026-02-30T12:00:00.000Z" },
      { ...input, opensAt: "2026-11-01T13:00:00+01:00" }, { ...input, closesAt: input.opensAt },
      { ...input, status: "OPEN" }, { ...input, createdByUserId: memberId },
      { ...input, publish: true }, { ...input, ruleProfileId: "unit-abstention-v1" },
      { ...input, amendment: null }, { ...input, orgId: organizationId }, { ...input, motionType: "OWNER_VOTING" },
    ]) {
      const response = await app.inject({ method: "POST", url: "/motions", headers: await headers(), payload: invalid });
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().detail, "The request contains invalid input.");
    }
    assert.equal(rows.length, 0); assert.equal(calls.length, 0);
  });
});

test("draft HTTP enforces the exact scheduled minimum before writes, including sub-millisecond boundary input", async () => {
  await withApp(async ({ app, calls, rows, headers }) => {
    for (const [opensAt, closesAt] of [
      ["2026-11-01T12:00:00.000Z", "2026-11-01T12:29:59.999Z"],
      ["2026-11-01T12:00:00.0001Z", "2026-11-01T12:30:00.0000Z"],
      ["2026-11-01T12:00:00.999999Z", "2026-11-01T12:30:00.999998Z"],
      ["2026-11-01T12:00:00.0000000000000000001Z", "2026-11-01T12:30:00Z"],
    ]) {
      const response = await app.inject({ method: "POST", url: "/motions", headers: await headers(), payload: { ...input, opensAt, closesAt } });
      assert.equal(response.statusCode, 400);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.deepEqual(response.json(), { detail: "The request contains invalid input." });
    }
    assert.equal(calls.length, 0); assert.equal(rows.length, 0);
    for (const [opensAt, closesAt] of [
      ["2026-11-01T12:00:00Z", "2026-11-01T12:30:00Z"],
      ["2026-11-01T12:00:00.999Z", "2026-11-01T12:30:00.999Z"],
      ["2026-11-01T12:00:00.0001Z", "2026-11-01T12:30:00.000100Z"],
      ["2026-11-01T12:00:00.0001Z", "2026-11-01T12:30:00.0002Z"],
      ["2000-01-01T23:45:00.000Z", "2000-01-02T00:15:00.001Z"],
    ]) {
      const response = await app.inject({ method: "POST", url: "/motions", headers: await headers(), payload: { ...input, opensAt, closesAt } });
      assert.equal(response.statusCode, 201);
      assert.equal(response.json().opensAt, new Date(opensAt!).toISOString());
      assert.equal(response.json().closesAt, new Date(closesAt!).toISOString());
    }
    assert.equal(calls.length, 5); assert.equal(rows.length, 5);
  });
});

test("motion reads preserve legacy short-window metadata without applying a new write rule", async () => {
  await withApp(async ({ app, rows, headers }) => {
    const legacy = record({ closesAt: new Date(new Date(input.opensAt).getTime() + 60_000) });
    rows.push(legacy);
    const response = await app.inject({ method: "GET", url: `/motions/${legacy.id}`, headers: await headers() });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().closesAt, legacy.closesAt!.toISOString());
    const list = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts`, headers: await headers() });
    assert.deepEqual(list.json(), { items: [response.json()], nextCursor: null });
  });
});

test("motion HTTP listing requires explicit scope context and applies bounded lifecycle partitions", async () => {
  await withApp(async ({ app, rows, calls, headers }) => {
    for (const status of ["DRAFT", "IN_PROGRESS", "PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED", "CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN"] as const) rows.push(record({ status }));
    const active = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}`, headers: await headers() });
    assert.equal(active.statusCode, 200);
    assert.deepEqual(active.json().items.map((row: { status: string }) => row.status).sort(), ["PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED"].sort());
    assert.equal((calls.at(-1)!.args[2] as { limit: number }).limit, 50);
    const past = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=past&limit=2`, headers: await headers() });
    assert.equal(past.json().items.length, 2);
    assert.equal(typeof past.json().nextCursor, "string");
    const drafts = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts`, headers: await headers(memberId) });
    assert.deepEqual(drafts.json(), { items: [], nextCursor: null });
    const previous = calls.length;
    for (const url of ["/motions", `/motions?organizationId=${organizationId}&scope=all`, `/motions?organizationId=${organizationId}&limit=0`, `/motions?organizationId=${organizationId}&limit=101`, `/motions?organizationId=${organizationId}&limit=1.5`, `/motions?organizationId=${organizationId}&userId=${adminId}`]) {
      assert.equal((await app.inject({ method: "GET", url, headers: await headers() })).statusCode, 400);
    }
    assert.equal(calls.length, previous);
    assert.equal(active.headers["cache-control"], "no-store");
  });
});

test("inaccessible drafts, foreign motions and unknown IDs have indistinguishable HTTP errors", async () => {
  await withApp(async ({ app, rows, headers }) => {
    const ownDraft = record(), foreign = record({ organizationId: randomUUID(), status: "PUBLISHED" });
    rows.push(ownDraft, foreign);
    for (const id of [ownDraft.id, foreign.id, randomUUID()]) {
      const response = await app.inject({ method: "GET", url: `/motions/${id}`, headers: await headers(memberId) });
      assert.equal(response.statusCode, 404);
      assert.deepEqual(response.json(), { detail: "The motion was not found." });
    }
    for (const user of [memberId, strangerId]) {
      const response = await app.inject({ method: "POST", url: "/motions", headers: await headers(user), payload: input });
      assert.equal(response.statusCode, 404);
      assert.deepEqual(response.json(), { detail: "The organization was not found." });
    }
    assert.equal(rows.length, 2);
  });
});

test("motion HTTP preserves retryable lifecycle failures and sanitizes persistence/corrupt metadata errors", async () => {
  await withApp(async ({ app, repository, rows, headers }) => {
    repository.createDraft = async () => { throw new UserLifecycleTimeoutError(new Error("private lock detail")); };
    const timeout = await app.inject({ method: "POST", url: "/motions", headers: await headers(), payload: input });
    assert.equal(timeout.statusCode, 503);
    repository.createDraft = async () => { throw new Error(`private database detail ${adminId}`); };
    const failure = await app.inject({ method: "POST", url: "/motions", headers: await headers(), payload: input });
    assert.equal(failure.statusCode, 500);
    assert.deepEqual(failure.json(), { detail: "An unexpected error occurred." });
    const corrupt = record({ passingThreshold: new Prisma.Decimal("0.66001") });
    rows.push(corrupt);
    const response = await app.inject({ method: "GET", url: `/motions/${corrupt.id}`, headers: await headers() });
    assert.equal(response.statusCode, 500, "stored excess precision must never be silently rounded into a success DTO");
    assert.deepEqual(response.json(), failure.json());
    assert.equal(response.headers["cache-control"], "no-store");
  });
});

test("candidate OpenAPI describes exact legacy metadata and no publication/profile or ballot capabilities", async () => {
  await withApp(async ({ app }) => {
    const document = (await app.inject({ method: "GET", url: "/documentation/json" })).json();
    assert.equal(document.paths["/motions"].post.operationId, "createCoreMotionDraft");
    assert.deepEqual(document.paths["/motions"].post.security, [{ CoreAccessToken: [] }]);
    assert.ok(document.paths["/motions/{motionId}"].get.responses[404]);
    assert.equal(document.paths["/motions/{motionId}"].patch.operationId, "updateCoreMotionDraft");
    assert.equal(document.paths["/motions/{motionId}/publish"], undefined);
    const schema = document.paths["/motions"].post.requestBody.content["application/json"].schema;
    assert.ok(schema.required.includes("passingThreshold"));
    assert.equal(schema.additionalProperties, false);
    assert.equal(schema.properties.ruleProfileId, undefined);
    assert.equal(schema.properties.createdByUserId, undefined);
  }, { documentationEnabled: true });
});

test("PATCH exposes only nonempty ordinary fields, uniform authority errors, no-store and sanitized conflicts", async () => {
  await withApp(async ({ app, rows, calls, headers, repository }) => {
    const current = record(); rows.push(current);
    const url = `/motions/${current.id}`;
    for (const payload of [{}, { title: null }, { organizationId }, { status: "OPEN" }, { publishedAt: null }, { revision: 1 }, { attachmentId: null }, { opensAt: "2026-02-30T12:00:00Z" }]) {
      const previous = calls.length;
      const response = await app.inject({ method: "PATCH", url, headers: await headers(), payload });
      assert.equal(response.statusCode, 400); assert.equal(calls.length, previous);
      assert.equal(response.headers["cache-control"], "no-store");
    }
    for (const user of [memberId, strangerId]) {
      const response = await app.inject({ method: "PATCH", url, headers: await headers(user), payload: { title: "Changed" } });
      assert.equal(response.statusCode, 404); assert.deepEqual(response.json(), { detail: "The motion was not found." });
    }
    const response = await app.inject({ method: "PATCH", url, headers: await headers(), payload: { title: " Updated title " } });
    assert.equal(response.statusCode, 200); assert.equal(response.json().title, "Updated title");
    assert.equal(response.json().publishedAt, null);
    current.status = "OPEN";
    assert.equal((await app.inject({ method: "PATCH", url, headers: await headers(), payload: { title: "Blocked" } })).statusCode, 409);
    repository.updateDraft = async () => { throw new UserLifecycleTimeoutError(new Error("private")); };
    assert.equal((await app.inject({ method: "PATCH", url, headers: await headers(), payload: { title: "Blocked" } })).statusCode, 503);
  });
});

test("cursor pages are explicit, deterministic, context checked and reauthorize every read", async () => {
  await withApp(async ({ app, rows, calls, headers }) => {
    rows.push(...Array.from({ length: 5 }, () => record()));
    const base = `/motions?organizationId=${organizationId}&scope=drafts&limit=2`;
    const seen: string[] = [];
    let cursor: string | null = null, firstCursor = "";
    do {
      const response: { statusCode: number; json(): { items: Array<{ id: string }>; nextCursor: string | null } } =
        await app.inject({ method: "GET", url: base + (cursor ? `&cursor=${cursor}` : ""), headers: await headers() });
      assert.equal(response.statusCode, 200);
      seen.push(...response.json().items.map((row: { id: string }) => row.id));
      cursor = response.json().nextCursor;
      firstCursor ||= cursor ?? "";
    } while (cursor);
    assert.deepEqual(seen, rows.map((row) => row.id).sort());
    for (const [url, user] of [
      [base + "&cursor=not-json", adminId],
      [base + `&cursor=${firstCursor}=`, adminId],
      [base.replace("scope=drafts", "scope=active") + `&cursor=${firstCursor}`, adminId],
      [base.replace(organizationId, randomUUID()) + `&cursor=${firstCursor}`, adminId],
      [base + `&cursor=${firstCursor}`, memberId],
    ] as const) {
      const previous = calls.length;
      assert.equal((await app.inject({ method: "GET", url, headers: await headers(user) })).statusCode, 400);
      assert.equal(calls.length, previous);
    }
  });
});

test("publishedAt comes only from recorded publication evidence, never updatedAt or status inference", async () => {
  await withApp(async ({ app, rows, headers }) => {
    for (const [status, evidence, expected] of [
      ["DRAFT", [], null], ["PUBLISHED", [], null], ["OPEN", [{ changedAt: now }], now.toISOString()],
    ] as const) {
      const row = record({ status, statusTransitions: [...evidence] }); rows.push(row);
      const response = await app.inject({ method: "GET", url: `/motions/${row.id}`, headers: await headers() });
      assert.equal(response.statusCode, 200); assert.equal(response.json().publishedAt, expected);
      assert.equal(response.json().statusTransitions, undefined);
    }
  });
});

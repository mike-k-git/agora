import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test, type TestContext } from "node:test";

import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "@fastify/type-provider-zod";

import { ApplicationError } from "../../src/errors/application-error";
import type { PrismaClient } from "../../src/generated/prisma/client";
import { accountExportRoutes } from "../../src/modules/auth/account-export";
import { createExportUnitBallotsClient } from "../../src/modules/auth/export-unit-ballots";
import type { AuthService } from "../../src/modules/auth/service";
import { DEFAULT_USER_LIFECYCLE_TIMEOUTS } from "../../src/modules/auth/user-lifecycle";
import type { MailService } from "../../src/modules/mail/contract";

const first = "4d003f60-972c-4e8d-ab06-d4a701354634";
const second = "d9740a95-9d26-46ca-9276-ed446543273b";
const email = "first@example.test";
const date = new Date("2026-11-11T00:00:00Z");
const notification = {
  id: first, type: "motion_published", title: "Motion published", message: null,
  readAt: date, createdAt: date, publicationMotionId: second,
};
const transition = {
  id: 9_007_199_254_740_993n, motionId: second,
  previousStatus: "DRAFT", newStatus: "PUBLISHED", changedAt: date,
};
const ballot = { motion_id: second, unit_id: first, weight: "1.0000", choice: "yes" as const, cast_at: date.toISOString() };

async function fixture(t: TestContext, options: {
  providerFetch?: typeof fetch;
  providerMissing?: boolean;
  mailFails?: boolean;
  eraseDuringRead?: boolean;
} = {}) {
  const app = Fastify();
  t.after(() => app.close());
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest("authentication", null);
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof ApplicationError ? error.statusCode :
      (error as { statusCode?: number }).statusCode ?? 500;
    return reply.code(status).send({ detail: error instanceof Error ? error.message : "Unexpected error" });
  });

  let erased = false;
  const auth = {
    async verifyAccessToken(token: string) {
      if (token !== "first") throw new Error("invalid token");
      return first;
    },
    async getCurrentUser() { return erased ? null : { id: first }; },
  } as unknown as AuthService;

  const authReads: string[] = [];
  const providerReads: string[] = [];
  const mailed: string[] = [];
  const reserved: string[] = [];
  const prisma = {
    async $transaction(callback: (tx: unknown) => unknown) {
      return callback({
        user: {
          async findUnique(query: { where: { id: string; anonymizedAt: null }; select: Record<string, unknown> }) {
            authReads.push(query.where.id);
            assert.equal(query.where.anonymizedAt, null);
            assert.equal(query.select.passwordHash, undefined);
            assert.equal(query.select.totpSecret, undefined);
            assert.equal(query.select.refreshTokens, undefined);
            const memberships = query.select.memberships as { select: { notifications: { select: Record<string, unknown> } } };
            assert.deepEqual(Object.keys(memberships.select.notifications.select).sort(), Object.keys(notification).sort());
            const transitions = query.select.motionStatusTransitions as { select: Record<string, unknown> };
            assert.deepEqual(Object.keys(transitions.select).sort(), Object.keys(transition).sort());
            return {
              id: query.where.id, email, firstName: "First", lastName: null,
              createdAt: date, updatedAt: date, oauthProvider: null, oauthSubject: null,
              memberships: [{ id: first, validTo: date, notifications: [notification] }],
              motionStatusTransitions: [transition],
              organizationAdmins: [], organizationRequests: [], claimedInvites: [], createdMotions: [],
              rosterAuthorizations: [{ rosterUnit: { motionId: second, snapshot: { motion: { status: "CANCELLED_BY_ADMIN" } } } }],
            };
          },
        },
        async $queryRaw(sql: TemplateStringsArray, ...parameters: unknown[]) {
          if (sql.join("").includes("FOR SHARE")) {
            assert.deepEqual(parameters, [first]);
            return [{ email, anonymizedAt: erased ? date : null }];
          }
          return [];
        },
      });
    },
  } as unknown as PrismaClient;
  const mail: MailService = {
    reserve(recipient, purpose) {
      assert.equal(recipient, email);
      reserved.push(purpose);
      return { kind: "reserved", reservation: { deliveryId: "notice", purpose } };
    },
    async send(reservation, content) {
      assert.equal(reservation.purpose, "export-done");
      assert.deepEqual(Object.keys(content), ["exportedAt"]);
      mailed.push(reservation.purpose);
      if (options.mailFails) throw new Error("unexpected mail failure");
      return { kind: "accepted" };
    },
  };
  const providerKey = options.providerFetch
    ? generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" })
    : undefined;
  const providerClient = providerKey && createExportUnitBallotsClient({
    baseUrl: "http://vms:8000",
    privateKeyBase64: Buffer.from(providerKey).toString("base64"),
    requestTimeoutMs: 2_000,
    fetch: options.providerFetch,
  });
  await app.register(accountExportRoutes, {
    auth, prisma, mail, lifecycleTimeouts: DEFAULT_USER_LIFECYCLE_TIMEOUTS,
    readUnitBallots: options.providerMissing ? undefined : async ({ userId }) => {
      providerReads.push(userId);
      if (options.eraseDuringRead) erased = true;
      return providerClient
        ? providerClient({ userId })
        : { kind: "success", data: { unit_ballots: [ballot] } };
    },
  });
  const exportAccount = () => app.inject({
    method: "POST", url: "/auth/account-export", headers: { authorization: "Bearer first" },
  });
  return { app, exportAccount, authReads, providerReads, mailed, reserved };
}

test("10.1-A: exports only the authenticated account with a readable private JSON attachment and a notice", async (t) => {
  const f = await fixture(t, { mailFails: true });
  const response = await f.exportAccount();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(response.headers["content-disposition"], 'attachment; filename="agora-account-export.json"');
  assert.match(response.body, /\n  "schema_version"/u);
  const file = response.json();
  assert.equal(file.profile.id, first);
  assert.equal(file.memberships[0].validTo, date.toISOString());
  assert.deepEqual(file.memberships[0].notifications, [{
    ...notification, readAt: date.toISOString(), createdAt: date.toISOString(),
  }]);
  assert.deepEqual(file.authored_motions, []);
  assert.deepEqual(file.motion_status_transitions, [{
    ...transition, id: "9007199254740993", changedAt: date.toISOString(),
  }]);
  assert.deepEqual(file.unit_ballots, [ballot]);
  assert.deepEqual(file.unit_ballot_motion_statuses, [{ motion_id: second, core_status: "CANCELLED_BY_ADMIN" }]);
  assert.match(file.unit_ballots_note, /co-owner/u);
  assert.deepEqual(f.authReads, [first]);
  assert.deepEqual(f.providerReads, [first]);
  assert.deepEqual(f.mailed, ["export-done"]);
});

test("10.2-A: refuses anonymous requests and rejects caller-supplied account selectors", async (t) => {
  const f = await fixture(t);
  const unauthenticated = await f.app.inject({ method: "POST", url: "/auth/account-export" });
  assert.equal(unauthenticated.statusCode, 401, unauthenticated.body);
  assert.equal(unauthenticated.headers["cache-control"], "private, no-store");

  for (const request of [{ url: `/auth/account-export?userId=${second}` }, {
    url: "/auth/account-export", payload: { userId: second },
  }]) {
    const response = await f.app.inject({
      method: "POST", headers: { authorization: "Bearer first" }, ...request,
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.headers["content-disposition"], undefined);
  }
  assert.deepEqual(f.authReads, []);
  assert.deepEqual(f.providerReads, []);
  assert.deepEqual(f.mailed, []);
});

for (const failure of ["returns HTTP 500", "is not configured"] as const) {
  test(`10.3-A: returns no attachment or confirmation when VMS ${failure}`, async (t) => {
    const upstreamRequests: string[] = [];
    const f = await fixture(t, failure === "returns HTTP 500" ? {
      providerFetch: async (input) => {
        upstreamRequests.push(String(input));
        return Response.json({ detail: "Synthetic private provider error" }, { status: 500 });
      },
    } : { providerMissing: true });
    const response = await f.exportAccount();
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.equal(response.headers["content-disposition"], undefined);
    assert.deepEqual(response.json(), { detail: "The account export is temporarily unavailable. Please retry." });
    assert.deepEqual(f.providerReads, failure === "returns HTTP 500" ? [first] : []);
    assert.deepEqual(upstreamRequests, failure === "returns HTTP 500"
      ? [`http://vms:8000/internal/v1/subjects/${first}/ballots`]
      : []);
    assert.deepEqual(f.reserved, []);
    assert.deepEqual(f.mailed, []);
  });
}

test("10.2-A: refuses to release an export when erasure commits during the VMS read", async (t) => {
  const f = await fixture(t, { eraseDuringRead: true });
  const response = await f.exportAccount();
  assert.equal(response.statusCode, 401);
  assert.match(String(response.headers["www-authenticate"]), /invalid_token/u);
  assert.equal(response.headers["content-disposition"], undefined);
  assert.deepEqual(f.mailed, []);
});

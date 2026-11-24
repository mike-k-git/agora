import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";
import { after, test } from "node:test";

import { buildApp } from "../../src/app";
import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createAccountErasureNotices } from "../../src/modules/auth/account-erasure-notice";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import { createAddressLimiter } from "../../src/modules/mail/address-limiter";
import type { MailSendOutcome } from "../../src/modules/mail/contract";
import { createMailLinks } from "../../src/modules/mail/links";
import { createMailService } from "../../src/modules/mail/service";
import type { SmtpTransport } from "../../src/modules/mail/smtp-transport";
import type { MembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";
import type { OrganizationsService } from "../../src/modules/organizations/service";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !decodeURIComponent(new URL(databaseUrl).pathname.slice(1)).endsWith("_test")) {
  throw new Error("TEST_DATABASE_URL must name a database ending in _test");
}
type Message = Parameters<SmtpTransport["sendOnce"]>[0];
const fixtureSubjects = new Set<string>();

// Test-only cleanup for this file's synthetic subjects. The table locks and
// trigger changes live in ONE transaction: no other connection can write while
// guards are suspended, and a failed cleanup rolls everything back, including
// trigger state. Never leave pending jobs for unrelated outbox tests to claim.
async function deleteFixtureRows(database: DatabaseClient, userId: string) {
  await database.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`ALTER TABLE account_erasure_deliveries DISABLE TRIGGER account_erasure_deliveries_immutable`;
    await tx.$executeRaw`ALTER TABLE account_erasure_events DISABLE TRIGGER account_erasure_events_immutable`;
    await tx.accountErasureDelivery.deleteMany({ where: { event: { subjectId: userId } } });
    await tx.accountErasureEvent.deleteMany({ where: { subjectId: userId } });
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.user.deleteMany({ where: { id: userId } });
    await tx.$executeRaw`ALTER TABLE account_erasure_events ENABLE TRIGGER account_erasure_events_immutable`;
    await tx.$executeRaw`ALTER TABLE account_erasure_deliveries ENABLE TRIGGER account_erasure_deliveries_immutable`;
  });
}

async function setup() {
  const database = createDatabaseClient(databaseUrl!), observer = createDatabaseClient(databaseUrl!);
  const email = `${randomUUID()}@example.test`, password = "synthetic-erasure-password";
  const at = new Date("2026-10-28T10:00:00.123Z");
  const passwords = await createPasswordService();
  const repository = createAuthRepository(database.prisma, () => at);
  const messages: Message[] = [], logFields: object[] = [];
  let httpLogs = "";
  const mailLogger = { info: (fields: object) => logFields.push(fields), warn: (fields: object) => logFields.push(fields), error: (fields: object) => logFields.push(fields) };
  const entered = Promise.withResolvers<void>();
  let send: SmtpTransport["sendOnce"] = async () => ({ kind: "accepted" });
  const mail = createMailService({ transport: { async sendOnce(message) {
    messages.push(message); entered.resolve(); return send(message);
  } }, limiter: createAddressLimiter({ limit: 1, windowSeconds: 900 }), links: createMailLinks("https://app.example.test"), retryDelaysMs: [], logger: mailLogger });
  const auth = createAuthService({ repository, passwords, erasureNotices: createAccountErasureNotices({ mail, logger: mailLogger }),
    accessTokens: createAccessTokenService(Buffer.alloc(32, 23)), refreshCredentials: createRefreshCredentialService() });
  const stream = new Writable({ write(chunk, _encoding, callback) { httpLogs += chunk.toString(); callback(); } });
  const app = buildApp({ auth, database, logger: { level: "info", stream }, organizations: {} as OrganizationsService,
    invitations: {} as InvitationsService, memberships: {} as MembershipsService, organizationRequests: {} as OrganizationRequestsService });
  let userId: string | undefined;
  async function cleanup() {
    try {
      await app.close();
      if (userId) await deleteFixtureRows(database, userId);
    } finally { await Promise.all([database.disconnect(), observer.disconnect()]); }
  }
  try {
    const registration = await app.inject({ method: "POST", url: "/auth/register", payload: { email, password } });
    assert.equal(registration.statusCode, 201); userId = registration.json().id as string;
    fixtureSubjects.add(userId);
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email, password } });
    assert.equal(login.statusCode, 200); const token = login.json().accessToken as string;
    return { database, observer, repository, mail, at, email, password, userId, token, messages, logFields,
      entered: entered.promise, cleanup, setSend(value: SmtpTransport["sendOnce"]) { send = value; },
      erase: (confirmation = password) => app.inject({ method: "POST", url: "/auth/account-erasure", headers: { authorization: `Bearer ${token}` }, payload: { password: confirmation } }),
      httpLogs: () => httpLogs,
    };
  } catch (error) { await cleanup(); throw error; }
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function fixture(run: (f: Fixture) => Promise<void>) {
  const f = await setup(); try { await run(f); } finally { await f.cleanup(); }
}
async function erasedState(f: Fixture) {
  const user = await f.observer.prisma.user.findUniqueOrThrow({ where: { id: f.userId } });
  assert.equal(user.email, null); assert.equal(user.passwordHash, null); assert.deepEqual(user.anonymizedAt, f.at);
  const events = await f.observer.prisma.accountErasureEvent.findMany({ where: { subjectId: f.userId }, include: { delivery: true } });
  assert.equal(events.length, 1); assert.deepEqual(events[0]!.erasedAt, f.at); assert.equal(events[0]!.delivery?.status, "PENDING");
  assert.equal(JSON.stringify(events).includes(f.email), false, "notice recipient must not be persisted in the erasure event");
}

test("10.7-A, 10.11-A: erasure HTTP notice observes committed pseudonymization/event and holds no user transaction lock during SMTP", async () => {
  await fixture(async (f) => {
    const checked = Promise.withResolvers<void>();
    f.setSend(async (message) => {
      try {
        assert.equal(message.to, f.email); await erasedState(f);
        await f.observer.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM users WHERE id=${f.userId}::uuid FOR UPDATE NOWAIT`;
        });
        checked.resolve(); return { kind: "accepted" };
      } catch (error) { checked.reject(error); throw error; }
    });
    const response = await f.erase(); assert.equal(response.statusCode, 204); assert.equal(response.body, "");
    assert.equal(response.headers["cache-control"], "no-store"); await checked.promise; await turn();
    assert.equal(f.messages.length, 1); assert.equal(f.messages[0]!.text.includes("https://"), false);
    for (const secret of [f.email, f.password, f.token]) {
      assert.equal(f.httpLogs().includes(secret), false); assert.equal(JSON.stringify(f.logFields).includes(secret), false);
    }
  });
});

test("10.8-A: erasure HTTP does not wait for SMTP after commit and preserves 204 while the transport is stalled", async () => {
  await fixture(async (f) => {
    const release = Promise.withResolvers<MailSendOutcome>();
    f.setSend(() => release.promise);
    let timer: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([f.erase(), new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error("Erasure waited for SMTP")), 2000); })]);
      assert.equal(response.statusCode, 204); await f.entered; await erasedState(f); assert.equal(f.messages.length, 1);
    } finally { if (timer) clearTimeout(timer); release.resolve({ kind: "accepted" }); await turn(); }
  });
});

test("erasure HTTP rollback after pseudonymization prevents notice and restores credentials/sessions", async () => {
  await fixture(async (f) => {
    const actual = f.repository.eraseAccount;
    f.repository.eraseAccount = (input) => actual({ ...input, eventId: "synthetic-invalid-uuid" });
    const response = await f.erase(); assert.equal(response.statusCode, 500); await turn();
    assert.deepEqual(response.json(), { detail: "An unexpected error occurred." }); assert.equal(f.messages.length, 0);
    const user = await f.observer.prisma.user.findUniqueOrThrow({ where: { id: f.userId } });
    assert.equal(user.email, f.email); assert.equal(user.anonymizedAt, null); assert.ok(user.passwordHash);
    assert.equal(await f.observer.prisma.refreshToken.count({ where: { userId: f.userId } }), 1);
    assert.equal(await f.observer.prisma.accountErasureEvent.count({ where: { subjectId: f.userId } }), 0);
  });
});

test("concurrent erasure HTTP requests send one notice for the single committed winner", async () => {
  await fixture(async (f) => {
    const actual = f.repository.findAccountErasureCredentials, ready = Promise.withResolvers<void>(); let reads = 0;
    f.repository.findAccountErasureCredentials = async (userId) => {
      const snapshot = await actual(userId); if (++reads === 2) ready.resolve(); await ready.promise; return snapshot;
    };
    const responses = await Promise.all([f.erase(), f.erase()]);
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [204, 401]); await f.entered; await turn();
    assert.equal(f.messages.length, 1); await erasedState(f);
  });
});

test("erasure HTTP password failure neither reserves a notice nor changes the active account", async () => {
  await fixture(async (f) => {
    assert.equal((await f.erase("wrong-synthetic-password")).statusCode, 401); await turn(); assert.equal(f.messages.length, 0);
    assert.equal(f.mail.reserve(f.email, "account-erased").kind, "reserved", "wrong password must not consume the notice budget");
    assert.equal((await f.observer.prisma.user.findUniqueOrThrow({ where: { id: f.userId } })).email, f.email);
  });
});

test("erasure HTTP losing a password-change race never sends its reserved notice", async () => {
  await fixture(async (f) => {
    const actual = f.repository.eraseAccount;
    f.repository.eraseAccount = async (input) => {
      await f.observer.prisma.user.update({ where: { id: f.userId }, data: { passwordHash: "synthetic-replacement-hash" } });
      return actual(input);
    };
    assert.equal((await f.erase()).statusCode, 401); await turn(); assert.equal(f.messages.length, 0);
    assert.equal((await f.observer.prisma.user.findUniqueOrThrow({ where: { id: f.userId } })).email, f.email);
  });
});

test("erasure HTTP recipient-change race skips stale delivery without refusing erasure", async () => {
  await fixture(async (f) => {
    const actual = f.repository.eraseAccount;
    f.repository.eraseAccount = async (input) => {
      await f.observer.prisma.user.update({ where: { id: f.userId }, data: { email: `${randomUUID()}@example.test` } });
      return actual(input);
    };
    assert.equal((await f.erase()).statusCode, 204); await turn(); assert.equal(f.messages.length, 0); await erasedState(f);
  });
});

test("erasure HTTP mail limit cannot prevent the committed action", async () => {
  await fixture(async (f) => {
    assert.equal(f.mail.reserve(f.email, "export-done").kind, "reserved");
    assert.equal((await f.erase()).statusCode, 204); await turn(); assert.equal(f.messages.length, 0); await erasedState(f);
  });
});

for (const outcome of [{ kind: "retryable", reason: "connection-failed" }, { kind: "unknown", reason: "no-final-reply" },
  { kind: "operator-required", reason: "smtp-rejected" }] as const) {
  test(`10.8-A: erasure HTTP ${outcome.kind} mail result preserves committed 204 without caller replay`, async () => {
    await fixture(async (f) => {
      f.setSend(async () => outcome); assert.equal((await f.erase()).statusCode, 204); await f.entered; await turn();
      assert.equal(f.messages.length, 1); await erasedState(f);
      assert.equal(f.httpLogs().includes(f.email), false); assert.equal(JSON.stringify(f.logFields).includes(f.email), false);
    });
  });
}

async function seedCleanupFixture(database: DatabaseClient, at: Date) {
  const userId = randomUUID(), eventId = randomUUID(), passwordHash = "synthetic-cleanup-hash";
  fixtureSubjects.add(userId);
  try {
    await database.prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash } });
    const erased = await createAuthRepository(database.prisma, () => at).eraseAccount({ userId, eventId, passwordHash });
    assert.notEqual(erased, "not-authorized");
    return { userId, eventId };
  } catch (error) { await deleteFixtureRows(database, userId); throw error; }
}

async function assertImmutabilityEnabled(database: DatabaseClient) {
  const triggers = await database.prisma.$queryRaw<Array<{ name: string; enabled: string }>>`
    SELECT tgname AS name, tgenabled::text AS enabled FROM pg_trigger
    WHERE tgrelid IN ('account_erasure_events'::regclass, 'account_erasure_deliveries'::regclass)
      AND tgname IN ('account_erasure_events_immutable', 'account_erasure_deliveries_immutable')
    ORDER BY tgname`;
  assert.deepEqual(triggers, [
    { name: "account_erasure_deliveries_immutable", enabled: "O" },
    { name: "account_erasure_events_immutable", enabled: "O" },
  ]);
}

after(async () => {
  const database = createDatabaseClient(databaseUrl!);
  try {
    const subjects = [...fixtureSubjects];
    assert.equal(await database.prisma.accountErasureDelivery.count({ where: { event: { subjectId: { in: subjects } } } }), 0, "notice tests must leave no delivery, due or future");
    assert.equal(await database.prisma.accountErasureEvent.count({ where: { subjectId: { in: subjects } } }), 0, "notice tests must leave no synthetic event");
    assert.equal(await database.prisma.user.count({ where: { id: { in: subjects } } }), 0, "notice tests must leave no synthetic account");
    await assertImmutabilityEnabled(database);
  } finally { await database.disconnect(); }
});

test("notice fixture cleanup removes its due and future jobs, preserves another subject, and leaves guards enabled", async () => {
  const database = createDatabaseClient(databaseUrl!);
  const fixtures: Array<{ userId: string; eventId: string }> = [];
  try {
    for (const offset of [-60_000, 60_000]) fixtures.push(await seedCleanupFixture(database, new Date(Date.now() + offset)));
    const [own, other] = fixtures; assert.ok(own && other);
    const retained = await database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: other.eventId }, include: { delivery: true } });
    await deleteFixtureRows(database, own.userId);
    assert.equal(await database.prisma.accountErasureDelivery.count({ where: { eventId: own.eventId } }), 0);
    assert.equal(await database.prisma.accountErasureEvent.count({ where: { subjectId: own.userId } }), 0);
    assert.equal(await database.prisma.user.count({ where: { id: own.userId } }), 0);
    assert.deepEqual(await database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: other.eventId }, include: { delivery: true } }), retained);
    await assertImmutabilityEnabled(database);
    await deleteFixtureRows(database, other.userId);
    assert.equal(await database.prisma.accountErasureDelivery.count({ where: { eventId: other.eventId } }), 0);
    assert.equal(await database.prisma.accountErasureEvent.count({ where: { subjectId: other.userId } }), 0);
    assert.equal(await database.prisma.user.count({ where: { id: other.userId } }), 0);
    await assertImmutabilityEnabled(database);
  } finally {
    try { for (const f of fixtures) await deleteFixtureRows(database, f.userId); }
    finally { await database.disconnect(); }
  }
});

test("notice fixture cleanup failure rolls back rows and trigger suspension before retry", async () => {
  const database = createDatabaseClient(databaseUrl!);
  let fixture: Awaited<ReturnType<typeof seedCleanupFixture>> | undefined;
  const name = `test_notice_cleanup_${randomUUID().replaceAll("-", "")}`;
  try {
    fixture = await seedCleanupFixture(database, new Date(Date.now() - 60_000));
    const before = await database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: fixture.eventId }, include: { delivery: true } });
    // Identifiers and UUID below are generated test constants, never user input.
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic notice cleanup failure'; END $$`);
    await database.prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE DELETE ON users FOR EACH ROW WHEN (OLD.id = '${fixture.userId}'::uuid) EXECUTE FUNCTION ${name}()`);
    await assert.rejects(deleteFixtureRows(database, fixture.userId));
    assert.deepEqual(await database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: fixture.eventId }, include: { delivery: true } }), before);
    assert.equal(await database.prisma.user.count({ where: { id: fixture.userId } }), 1);
    await assertImmutabilityEnabled(database);
  } finally {
    try {
      await database.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON users`);
      await database.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
      if (fixture) await deleteFixtureRows(database, fixture.userId);
    } finally { await database.disconnect(); }
  }
});

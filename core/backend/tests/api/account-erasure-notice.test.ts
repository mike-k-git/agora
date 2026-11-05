import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { test } from "node:test";

import { AccountErasureAuthorizationError, createAccountErasureService } from "../../src/modules/auth/account-erasure";
import { createAccountErasureNotices } from "../../src/modules/auth/account-erasure-notice";
import type { AccountErasureCredentials, AccountErasureRepository, EraseAccountResult } from "../../src/modules/auth/repository";
import { createAddressLimiter } from "../../src/modules/mail/address-limiter";
import type { MailService, MailSendOutcome } from "../../src/modules/mail/contract";
import { createMailLinks } from "../../src/modules/mail/links";
import { createMailService } from "../../src/modules/mail/service";
import type { SmtpTransport } from "../../src/modules/mail/smtp-transport";

const userId = "00000000-0000-4000-8000-000000000001", email = "synthetic-erasure@example.test";
const erasedAt = new Date("2026-10-28T10:00:00.123Z"), passwordHash = "synthetic-password-hash";
const committed = () => ({ kind: "erased" as const, recipient: email, erasedAt: new Date(erasedAt) });
function deferred<T>() { return Promise.withResolvers<T>(); }
function fixture(outcome: MailSendOutcome = { kind: "accepted" }) {
  const trace: string[] = [], logs: object[] = [], contents: unknown[] = [];
  const sent: Parameters<SmtpTransport["sendOnce"]>[0][] = [];
  const logger = { info: (fields: object) => logs.push(fields), warn: (fields: object) => logs.push(fields), error: (fields: object) => logs.push(fields) };
  const actual = createMailService({ transport: { async sendOnce(message) { trace.push("smtp"); sent.push(message); return outcome; } },
    limiter: createAddressLimiter({ limit: 3, windowSeconds: 900 }), links: createMailLinks("https://app.example.test"), retryDelaysMs: [], logger });
  const mail: MailService = {
    reserve(recipient, purpose) { trace.push("reserve"); return actual.reserve(recipient, purpose); },
    send(reservation, content) { contents.push(structuredClone(content)); return actual.send(reservation, content); },
  };
  const notices = createAccountErasureNotices({ mail, logger });
  let credentials: AccountErasureCredentials | null = { id: userId, email, passwordHash };
  let matches = true;
  const repository: AccountErasureRepository = {
    async findAccountErasureCredentials() { trace.push("snapshot"); return credentials; },
    async eraseAccount() { trace.push("commit"); return committed(); },
  };
  const service = createAccountErasureService({ repository, notices, passwords: {
    async hash() { throw new Error("unused"); }, async verify() { trace.push("password"); return matches; }, async verifyDummy() { trace.push("dummy"); },
  } });
  return { trace, logs, contents, sent, logger, mail, notices, repository, service,
    setCredentials(value: AccountErasureCredentials | null) { credentials = value; }, setMatches(value: boolean) { matches = value; } };
}

test("erasure reserves after password verification, sends only after resolved commit and returns no notice data", async () => {
  const f = fixture(), waiting = deferred<void>(), release = deferred<EraseAccountResult>();
  f.repository.eraseAccount = async () => { f.trace.push("transaction"); waiting.resolve(); return release.promise; };
  const erasure = f.service.erase(userId, "password"); await waiting.promise;
  assert.deepEqual(f.trace, ["snapshot", "password", "reserve", "transaction"]); assert.equal(f.sent.length, 0);
  release.resolve(committed()); assert.equal(await erasure, undefined); await turn();
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0]!.to, email);
  assert.deepEqual(f.contents, [{ erasedAt }]);
  assert.equal(f.sent[0]!.text.includes("https://"), false, "erasure notice carries no confirmation link");
});

test("erasure rollback preserves the original error and never sends its prepared notice", async () => {
  const f = fixture(), error = new Error("private SQL address token");
  f.repository.eraseAccount = async () => { throw error; };
  await assert.rejects(f.service.erase(userId, "password"), (result) => result === error); await turn();
  assert.equal(f.sent.length, 0); assert.deepEqual(f.logs, []);
});

test("erasure credential failures never reserve or send a notice", async () => {
  for (const failure of ["missing", "oauth", "wrong-password"] as const) {
    const f = fixture();
    if (failure === "missing") f.setCredentials(null);
    if (failure === "oauth") f.setCredentials({ id: userId, email, passwordHash: null });
    if (failure === "wrong-password") f.setMatches(false);
    await assert.rejects(f.service.erase(userId, "password"), AccountErasureAuthorizationError); await turn();
    assert.equal(f.trace.includes("reserve"), false); assert.equal(f.trace.includes("commit"), false); assert.equal(f.sent.length, 0);
  }
});

test("erasure losing the locked credential race does not send a preflight reservation", async () => {
  const f = fixture(); f.repository.eraseAccount = async () => "not-authorized";
  await assert.rejects(f.service.erase(userId, "password"), AccountErasureAuthorizationError); await turn();
  assert.equal(f.trace.includes("reserve"), true); assert.equal(f.sent.length, 0);
});

test("erasure skips changed locked recipients without refusing the committed action or sending to either address", async () => {
  const f = fixture(); f.repository.eraseAccount = async () => ({ ...committed(), recipient: "replacement@example.test" });
  await f.service.erase(userId, "password"); await turn(); assert.equal(f.sent.length, 0);
});

test("erasure captures preflight credential primitives before password verification awaits", async () => {
  const f = fixture(), credentials = { id: userId, email, passwordHash }, entered = deferred<void>(), release = deferred<boolean>();
  f.setCredentials(credentials);
  const service = createAccountErasureService({ repository: f.repository, notices: f.notices, passwords: {
    async hash() { throw new Error("unused"); }, async verify() { entered.resolve(); return release.promise; }, async verifyDummy() {},
  } });
  f.repository.eraseAccount = async (input) => { assert.equal(input.passwordHash, passwordHash); return committed(); };
  const erasure = service.erase(userId, "password"); await entered.promise;
  credentials.email = "mutated@example.test"; credentials.passwordHash = "mutated-hash";
  release.resolve(true); await erasure; await turn(); assert.equal(f.sent[0]!.to, email);
});

test("erasure notice limit, invalid address and absent address never prevent erasure", async () => {
  for (const reason of ["limited", "invalid", "absent"] as const) {
    const f = fixture();
    if (reason === "limited") for (let n = 0; n < 3; n++) f.mail.reserve(email, "account-erased");
    else f.setCredentials({ id: userId, passwordHash, email: reason === "invalid" ? "not-an-address" : null });
    await f.service.erase(userId, "password"); await turn(); assert.equal(f.trace.includes("commit"), true); assert.equal(f.sent.length, 0);
  }
});

for (const outcome of [{ kind: "accepted" }, { kind: "retryable", reason: "connection-failed" },
  { kind: "unknown", reason: "no-final-reply" }, { kind: "operator-required", reason: "smtp-rejected" }] as const) {
  test(`erasure notice ${outcome.kind} cannot change the committed action or trigger caller retries`, async () => {
    const f = fixture(outcome); await f.service.erase(userId, "password"); await turn();
    assert.equal(f.sent.length, 1); assert.deepEqual(f.contents, [{ erasedAt }]);
    assert.equal(JSON.stringify(f.logs).includes(email), false); assert.equal(JSON.stringify(f.logs).includes(passwordHash), false);
  });
}

test("erasure notice does not await an SMTP promise that never resolves", async () => {
  const f = fixture(), entered = deferred<void>();
  f.mail.send = async () => { entered.resolve(); return new Promise<MailSendOutcome>(() => {}); };
  assert.equal(await f.service.erase(userId, "password"), undefined); await entered.promise;
});

test("erasure notice contains synchronous and asynchronous send failures with fixed secret-free diagnostics", async () => {
  for (const mode of ["sync", "async"] as const) {
    const f = fixture(), error = new Error(email + " private password SQL token"); error.name = email;
    f.mail.send = mode === "sync" ? () => { throw error; } : async () => { throw error; };
    await f.service.erase(userId, "password"); await turn();
    assert.deepEqual(f.logs, [{ errorCode: "account_erasure_notice_failed" }]);
  }
});

test("erasure notice reservation/logger failures cannot replace an erasure result", async () => {
  const f = fixture(); f.mail.reserve = () => { throw new Error(email); }; f.logger.error = () => { throw new Error("private logger text"); };
  await f.service.erase(userId, "password"); assert.equal(f.trace.includes("commit"), true);
});

test("erasure prepared notice is one-use and captures its commit time before the detached send", async () => {
  const f = fixture(), notify = f.notices.prepare(email)!;
  const result = committed(); notify(result); notify(result); result.erasedAt.setTime(0);
  await turn(); assert.equal(f.sent.length, 1); assert.deepEqual(f.contents, [{ erasedAt }]);
});

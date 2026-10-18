import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { test } from "node:test";

import { decodeJwt, jwtVerify } from "jose";

import {
  createVmsUserTokenSigner,
  InvalidVmsUserTokenInputError,
  VmsUserTokenDeadlineReachedError,
} from "../../src/modules/motions/vms-user-token";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
const userId = randomUUID();
const now = new Date("2026-10-07T12:00:00.000Z");
const seconds = (value: Date) => Math.floor(value.getTime() / 1_000);
function signer(overrides: { now?: () => Date; tokenLifetimeSeconds?: number; privateKeyBase64?: string } = {}) {
  return createVmsUserTokenSigner({ privateKeyBase64, now: () => now, ...overrides });
}
async function verify(token: string, currentDate = now) {
  return jwtVerify(token, publicKey, { algorithms: ["ES256"], issuer: "core", audience: "cast-withdraw", typ: "voting-user+jwt", clockTolerance: 30, currentDate });
}

test("user capability has exactly the accepted claims/header and never uses a service signature", async () => {
  const token = await signer().issueForMotion({ userId: userId.toUpperCase(), closesAt: new Date(now.getTime() + 600_000) });
  const decoded = await verify(token);
  assert.deepEqual(decoded.protectedHeader, { alg: "ES256", typ: "voting-user+jwt" });
  assert.deepEqual(decoded.payload, { iss: "core", sub: userId, aud: "cast-withdraw", iat: seconds(now), exp: seconds(now) + 300 });
  const serviceKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey;
  await assert.rejects(jwtVerify(token, serviceKey, { currentDate: now, clockTolerance: 30 }));
});

test("capability lifetime is capped by both the legacy maximum and each motion's close", async () => {
  const closesAt = new Date(now.getTime() + 120_000);
  const payload = decodeJwt(await signer().issueForMotion({ userId, closesAt }));
  assert.equal(payload.exp, seconds(closesAt) - 30);
  assert.ok(payload.exp! - payload.iat! <= 300);
  assert.ok((payload.exp! + 30) * 1_000 <= closesAt.getTime());
  const short = decodeJwt(await signer({ tokenLifetimeSeconds: 60 }).issueForMotion({ userId, closesAt: new Date(now.getTime() + 600_000) }));
  assert.equal(short.exp, seconds(now) + 60);
});

test("final 30-second window deliberately accepts an exp preceding iat through leeway", async () => {
  for (const remaining of [29_000, 15_000, 1_000]) {
    const closesAt = new Date(now.getTime() + remaining);
    const token = await signer().issueForMotion({ userId, closesAt });
    const decoded = await verify(token);
    assert.ok(decoded.payload.exp! < decoded.payload.iat!);
    assert.equal(decoded.payload.exp, seconds(closesAt) - 30);
    await assert.rejects(verify(token, closesAt));
  }
});

test("signer refuses past/at-close and the already-expired conservative subsecond boundary", async () => {
  for (const deadline of [new Date(now.getTime() - 1), now, new Date(now.getTime() + 999)]) {
    await assert.rejects(signer().issueForMotion({ userId, closesAt: deadline }), VmsUserTokenDeadlineReachedError);
  }
  const closesAt = new Date(now.getTime() + 1_999);
  const token = await signer().issueForMotion({ userId, closesAt });
  assert.equal(decodeJwt(token).exp, seconds(now) - 29);
  await assert.rejects(verify(token, new Date(now.getTime() + 1_000)));
});

test("signing that finishes after the effective deadline never returns a capability", async () => {
  let read = 0;
  const closesAt = new Date(now.getTime() + 15_000);
  await assert.rejects(signer({ now: () => ++read === 1 ? now : closesAt }).issueForMotion({ userId, closesAt }), VmsUserTokenDeadlineReachedError);
  assert.equal(read, 2);
});

test("mutating the supplied deadline during signing cannot extend the captured close", async () => {
  let read = 0;
  const originalClose = new Date(now.getTime() + 15_000);
  const closesAt = new Date(originalClose.getTime());
  await assert.rejects(signer({ now: () => {
    if (++read === 1) return now;
    closesAt.setTime(now.getTime() + 600_000);
    return originalClose;
  } }).issueForMotion({ userId, closesAt }), VmsUserTokenDeadlineReachedError);
});

test("later issuance uses the supplied motion close and cannot refresh after its deadline", async () => {
  let clock = now;
  const sender = signer({ now: () => clock });
  const earlyClose = new Date(now.getTime() + 120_000), lateClose = new Date(now.getTime() + 600_000);
  const first = decodeJwt(await sender.issueForMotion({ userId, closesAt: earlyClose }));
  const other = decodeJwt(await sender.issueForMotion({ userId, closesAt: lateClose }));
  assert.notEqual(first.exp, other.exp);
  clock = new Date(now.getTime() + 30_000);
  const refreshed = decodeJwt(await sender.issueForMotion({ userId, closesAt: earlyClose }));
  assert.equal(refreshed.iat, seconds(clock));
  assert.equal(refreshed.exp, first.exp);
  clock = earlyClose;
  await assert.rejects(sender.issueForMotion({ userId, closesAt: earlyClose }), VmsUserTokenDeadlineReachedError);
});

test("invalid identity/deadline/clock and incompatible signer configuration fail locally", async () => {
  const closesAt = new Date(now.getTime() + 600_000);
  await assert.rejects(signer().issueForMotion({ userId: "not-a-UUID", closesAt }), InvalidVmsUserTokenInputError);
  await assert.rejects(signer().issueForMotion({ userId, closesAt: new Date(NaN) }), InvalidVmsUserTokenInputError);
  await assert.rejects(signer({ now: () => new Date(NaN) }).issueForMotion({ userId, closesAt }), InvalidVmsUserTokenInputError);
  for (const tokenLifetimeSeconds of [0, 301, 1.5, NaN]) assert.throws(() => signer({ tokenLifetimeSeconds }));
  const wrong = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey;
  assert.throws(() => signer({ privateKeyBase64: Buffer.from(wrong.export({ format: "pem", type: "pkcs8" })).toString("base64") }));
  assert.throws(() => signer({ privateKeyBase64: "invalid" }));
});

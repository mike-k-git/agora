import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { decodeJwt, jwtVerify } from "jose";
import { z } from "zod";
import { BallotActionRefusedError, createBallotActionService } from "../../src/modules/motions/ballot-action";
import { createVmsBallotClient, InvalidBallotRequestError, type VmsBallotClient } from "../../src/modules/motions/vms-ballot-client";
import { createVmsUserTokenSigner } from "../../src/modules/motions/vms-user-token";

const root = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const template = z.strictObject({
  $schema: z.literal("../token.schema.json"),
  header: z.strictObject({ alg: z.literal("ES256"), typ: z.literal("voting-user+jwt") }),
  claims: z.strictObject({ iss: z.literal("core"), aud: z.literal("cast-withdraw"), sub: z.uuid(), exp: z.literal("+300s"), iat: z.literal("+0s") }),
}).parse(JSON.parse(readFileSync(resolve(root, "tokens/user.json"), "utf8")));
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
const now = new Date("2026-10-23T12:00:00.000Z");
const target = { userId: template.claims.sub, motionId: randomUUID(), unitId: randomUUID() };
const cast = { ...target, operation: "cast" as const, choice: "yes" as const };
const withdraw = { ...target, operation: "withdraw" as const };
const goodReceipt = { motion_id: target.motionId, unit_id: target.unitId, choice: "yes", salt: "ab".repeat(32), leaf_hash: "cd".repeat(32) };

function fixture(statuses: number[] = [201], options: {
  authorize?: (attempt: number) => Promise<{ closesAt: Date }>;
  onSend?: (attempt: number, init: RequestInit) => void;
  now?: () => Date;
} = {}) {
  const trace: string[] = [];
  const requests: RequestInit[] = [];
  const authorized: object[] = [];
  let checks = 0, signs = 0;
  const clock = options.now ?? (() => now);
  const actual = createVmsUserTokenSigner({ privateKeyBase64, now: clock });
  const client = createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 1_000,
    fetch: async (_url, init) => {
      trace.push("http"); requests.push(init!); options.onSend?.(requests.length, init!);
      const status = statuses[Math.min(requests.length - 1, statuses.length - 1)]!;
      return new Response(status === 204 ? null : JSON.stringify(status === 201 || status === 200 ? goodReceipt
        : { detail: status === 401 ? "invalid_token" : status === 403 ? "voter is not authorized" : status === 409 ? "motion is not open" : "lock is not available" }), { status });
    },
  });
  const service = createBallotActionService({ client, now: clock,
    authorize: async (received) => {
      trace.push("authorize"); checks += 1; authorized.push({ ...received });
      assert.ok(Object.isFrozen(received));
      return options.authorize ? options.authorize(checks) : { closesAt: new Date(now.getTime() + 600_000) };
    },
    signer: { async issueForMotion(input) { trace.push("sign"); signs += 1; return actual.issueForMotion(input); } },
  });
  return { service, trace, requests, authorized, counts: () => ({ checks, signs, sends: requests.length }) };
}

test("action authorization precedes signing/HTTP and user JWT matches the merged template", async () => {
  const f = fixture(); const result = await f.service.act(cast);
  assert.equal(result.kind, "success"); assert.deepEqual(f.trace, ["authorize", "sign", "http"]);
  assert.deepEqual(f.authorized, [target]);
  const token = new Headers(f.requests[0]!.headers).get("authorization")!.slice(7);
  const verified = await jwtVerify(token, publicKey, { algorithms: [template.header.alg], typ: template.header.typ,
    issuer: template.claims.iss, audience: template.claims.aud, currentDate: now, clockTolerance: 30 });
  assert.deepEqual(verified.protectedHeader, template.header);
  assert.deepEqual(verified.payload, { ...template.claims, iat: now.getTime() / 1_000, exp: now.getTime() / 1_000 + 300 });
  assert.equal(new Headers(f.requests[0]!.headers).has("cookie"), false);
});

for (const action of [cast, withdraw]) test(`${action.operation}: one invalid_token repeats all checks and signs again, with no third send`, async () => {
  const f = fixture([401, action.operation === "cast" ? 201 : 204]);
  assert.equal((await f.service.act(action)).kind, "success");
  assert.deepEqual(f.trace, ["authorize", "sign", "http", "authorize", "sign", "http"]);
  assert.deepEqual(f.authorized, [target, target]);
  assert.deepEqual(f.requests.map((r) => r.body), action.operation === "cast" ? [JSON.stringify({ unit_id: target.unitId, choice: "yes" }), JSON.stringify({ unit_id: target.unitId, choice: "yes" })] : [undefined, undefined]);
  const denied = fixture([401, 401, 201]);
  assert.deepEqual(await denied.service.act(action), { kind: "operator", errorCode: "invalid_token_retry_exhausted" });
  assert.deepEqual(denied.counts(), { checks: 2, signs: 2, sends: 2 });
});

test("failed account/frozen-unit/OPEN rechecks stop the additional send", async () => {
  for (const errorCode of ["access_refused", "motion_unavailable", "deadline_reached"] as const) {
    const f = fixture([401, 201], { authorize: async (attempt) => {
      if (attempt === 2) throw new BallotActionRefusedError(errorCode);
      return { closesAt: new Date(now.getTime() + 600_000) };
    } });
    assert.deepEqual(await f.service.act(cast), { kind: "refused", errorCode });
    assert.deepEqual(f.counts(), { checks: 2, signs: 1, sends: 1 });
  }
});

test("lock 503 requires voter resubmission and not-open 409 requires reconciliation, without auto replay", async () => {
  for (const action of [cast, withdraw]) for (const status of [503, 409]) {
    const f = fixture([status, 201]);
    assert.deepEqual(await f.service.act(action), status === 503 ? { kind: "retry", errorCode: "lock_unavailable" } : { kind: "rejected", errorCode: "motion_not_open" });
    assert.deepEqual(f.counts(), { checks: 1, signs: 1, sends: 1 });
  }
});

test("403 rechecks lost authority without another signature/send or provider-detail disclosure", async () => {
  const lost = fixture([403], { authorize: async (attempt) => {
    if (attempt === 2) throw new BallotActionRefusedError("access_refused");
    return { closesAt: new Date(now.getTime() + 600_000) };
  } });
  assert.deepEqual(await lost.service.act(cast), { kind: "refused", errorCode: "access_refused" });
  assert.deepEqual(lost.counts(), { checks: 2, signs: 1, sends: 1 });
  const mismatch = fixture([403]);
  assert.deepEqual(await mismatch.service.act(cast), { kind: "operator", errorCode: "http_403" });
  assert.deepEqual(mismatch.counts(), { checks: 2, signs: 1, sends: 1 });
});

test("deadline equality and fractional-second cutoff refuse before signing; expiry after a 401 cannot refresh", async () => {
  for (const close of [now.getTime() - 1, now.getTime(), now.getTime() + 999]) {
    const f = fixture([201], { authorize: async () => ({ closesAt: new Date(close) }) });
    assert.deepEqual(await f.service.act(cast), { kind: "refused", errorCode: "deadline_reached" });
    assert.deepEqual(f.counts(), { checks: 1, signs: 0, sends: 0 });
  }
  let clock = now;
  const f = fixture([401, 201], { now: () => clock, authorize: async () => ({ closesAt: new Date(now.getTime() + 10_500) }), onSend: () => { clock = new Date(now.getTime() + 10_000); } });
  assert.deepEqual(await f.service.act(cast), { kind: "refused", errorCode: "deadline_reached" });
  assert.deepEqual(f.counts(), { checks: 2, signs: 1, sends: 1 });
});

for (const action of [cast, withdraw]) test(`${action.operation}: only lost access explains a 403; every other recheck preserves http_403`, async () => {
  for (const mode of ["access_refused", "motion_unavailable", "deadline_reached", "clock", "changed-close", "invalid-close", "unexpected", "getter", "unchanged"] as const) {
    let clock = now;
    const f = fixture([403, 201], { now: () => clock,
      onSend: () => { if (mode === "clock") clock = new Date(now.getTime() + 600_000); },
      authorize: async (attempt) => {
        if (attempt === 2) {
          if (mode === "access_refused" || mode === "motion_unavailable" || mode === "deadline_reached") throw new BallotActionRefusedError(mode);
          if (mode === "unexpected") throw new Error("SECRET_RECHECK");
          if (mode === "getter") {
            const error = new BallotActionRefusedError("access_refused");
            Object.defineProperty(error, "errorCode", { get() { throw new Error("SECRET_GETTER"); } });
            throw error;
          }
          if (mode === "invalid-close") return { closesAt: new Date(NaN) };
          if (mode === "changed-close") return { closesAt: new Date(now.getTime() + 700_000) };
        }
        return { closesAt: new Date(now.getTime() + 600_000) };
      },
    });
    assert.deepEqual(await f.service.act(action), mode === "access_refused"
      ? { kind: "refused", errorCode: "access_refused" } : { kind: "operator", errorCode: "http_403" });
    assert.deepEqual(f.counts(), { checks: 2, signs: 1, sends: 1 });
  }
});

test("cast and withdraw ambiguous server outcomes never recheck, sign again or resend", async () => {
  for (const action of [cast, withdraw]) for (const status of [500, 502, 503, 504]) {
    let sends = 0, checks = 0, signs = 0;
    const signer = createVmsUserTokenSigner({ privateKeyBase64, now: () => now });
    const service = createBallotActionService({ now: () => now,
      authorize: async () => { checks += 1; return { closesAt: new Date(now.getTime() + 600_000) }; },
      signer: { async issueForMotion(input) { signs += 1; return signer.issueForMotion(input); } },
      client: createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 100,
        fetch: async () => { sends += 1; return Response.json({ detail: "SECRET_SERVER_DETAIL" }, { status }); },
      }),
    });
    const result = await service.act(action);
    assert.equal(result.kind, "unknown");
    assert.ok(!JSON.stringify(result).includes("SECRET_SERVER_DETAIL"));
    assert.deepEqual({ checks, signs, sends }, { checks: 1, signs: 1, sends: 1 });
  }
});

test("fresh token in the final 30 seconds can have exp before iat but never extends the original close", async () => {
  let clock = now;
  const f = fixture([401, 201], { now: () => clock,
    authorize: async () => ({ closesAt: new Date(now.getTime() + 15_000) }),
    onSend: (attempt) => { if (attempt === 1) clock = new Date(now.getTime() + 1_000); },
  });
  assert.equal((await f.service.act(cast)).kind, "success");
  const claims = f.requests.map((request) => decodeJwt(new Headers(request.headers).get("authorization")!.slice(7)));
  assert.ok(claims.every((c) => c.exp! < c.iat!));
  assert.equal(claims[0]!.exp, claims[1]!.exp);
  assert.equal(claims[1]!.iat, claims[0]!.iat! + 1);
  assert.equal((claims[1]!.exp! + 30) * 1_000, now.getTime() + 15_000);
});

test("Unauthorized is not the invalid_token retry signal", async () => {
  let checks = 0, sends = 0;
  const service = createBallotActionService({ now: () => now,
    authorize: async () => { checks += 1; return { closesAt: new Date(now.getTime() + 600_000) }; },
    signer: createVmsUserTokenSigner({ privateKeyBase64, now: () => now }),
    client: createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 100,
      fetch: async () => { sends += 1; return Response.json({ detail: "Unauthorized" }, { status: 401 }); },
    }),
  });
  assert.deepEqual(await service.act(cast), { kind: "operator", errorCode: "http_401" });
  assert.equal(checks, 1); assert.equal(sends, 1);
});

test("retry cannot adopt an extended or replaced deadline, and caller mutation cannot change the action", async () => {
  const changed = fixture([401, 201], { authorize: async (attempt) => ({ closesAt: new Date(now.getTime() + attempt * 600_000) }) });
  assert.deepEqual(await changed.service.act(cast), { kind: "operator", errorCode: "ballot_preflight_failure" });
  assert.equal(changed.requests.length, 1);
  const mutable = { ...cast };
  const fixed = fixture([401, 201], { onSend: (attempt) => {
    if (attempt === 1) { mutable.unitId = randomUUID(); mutable.userId = randomUUID(); mutable.choice = "no" as "yes"; }
  } });
  assert.equal((await fixed.service.act(mutable)).kind, "success");
  assert.deepEqual(fixed.authorized, [target, target]);
  assert.deepEqual(fixed.requests.map((r) => JSON.parse(String(r.body)).choice), ["yes", "yes"]);
});

test("a scheduling pause after signing cannot send an expired short-lived capability", async () => {
  let clock = now, sends = 0;
  const signer = createVmsUserTokenSigner({ privateKeyBase64, tokenLifetimeSeconds: 1, now: () => clock });
  const service = createBallotActionService({ now: () => clock,
    authorize: async () => ({ closesAt: new Date(now.getTime() + 600_000) }),
    signer: { async issueForMotion(input) { const token = await signer.issueForMotion(input); clock = new Date(now.getTime() + 31_000); return token; } },
    client: { requestTimeoutMs: 1_000, async cast() { sends += 1; throw new Error("must not send"); }, async withdraw() { throw new Error("must not send"); } },
  });
  assert.deepEqual(await service.act(cast), { kind: "refused", errorCode: "deadline_reached" }); assert.equal(sends, 0);
});

test("unknown outcomes, malformed success and exceptions never automatically replay or reveal credentials/errors", async () => {
  const secret = "SECRET_BALLOT_OR_CAPABILITY";
  for (const mode of ["transport", "body", "malformed", "client"] as const) {
    let sends = 0, checks = 0;
    const client = createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 100,
      fetch: async () => {
        sends += 1;
        if (mode === "transport") throw new Error(secret);
        if (mode === "body") return new Response(new ReadableStream({ start(c) { c.error(new Error(secret)); } }), { status: 201 });
        return Response.json({ ...goodReceipt, extra: secret }, { status: 201 });
      },
    });
    const broken: VmsBallotClient = { requestTimeoutMs: 100, async cast() { sends += 1; throw new Error(secret); }, async withdraw() { throw new Error(secret); } };
    const service = createBallotActionService({ client: mode === "client" ? broken : client, now: () => now,
      signer: createVmsUserTokenSigner({ privateKeyBase64, now: () => now }),
      authorize: async () => { checks += 1; return { closesAt: new Date(now.getTime() + 600_000) }; },
    });
    const result = await service.act(cast);
    assert.equal(result.kind, "unknown"); assert.equal(sends, 1); assert.equal(checks, 1);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});

test("authority, signing and configuration errors stay local and sanitized", async () => {
  for (const stage of ["authorize", "sign", "clock"] as const) {
    let sends = 0;
    const service = createBallotActionService({ now: () => stage === "clock" ? new Date(NaN) : now,
      authorize: async () => { if (stage === "authorize") throw new Error("SECRET_ACCOUNT"); return { closesAt: new Date(now.getTime() + 600_000) }; },
      signer: { async issueForMotion() { throw new Error("SECRET_SIGNER"); } },
      client: { requestTimeoutMs: 100, async cast() { sends += 1; throw new Error("must not send"); }, async withdraw() { throw new Error("must not send"); } },
    });
    assert.deepEqual(await service.act(cast), { kind: "operator", errorCode: "ballot_preflight_failure" }); assert.equal(sends, 0);
  }
  const poisoned = new BallotActionRefusedError("access_refused");
  Object.defineProperty(poisoned, "errorCode", { get() { throw new Error("SECRET_GETTER"); } });
  const f = fixture([201], { authorize: async () => { throw poisoned; } });
  assert.deepEqual(await f.service.act(cast), { kind: "operator", errorCode: "ballot_preflight_failure" });
});

test("invalid action input is refused before authorization, including implicit unit, abstain and panel flags", async () => {
  const f = fixture();
  for (const bad of [{ ...cast, unitId: undefined }, { ...cast, choice: "abstain" }, { ...cast, panel: "admin" }, { ...withdraw, choice: "yes" }, { ...cast, userId: "SECRET" }]) {
    await assert.rejects(f.service.act(bad), InvalidBallotRequestError);
  }
  assert.deepEqual(f.trace, []);
});

test("co-owners and multiple explicit units remain separate actions, with the same requested identity in every capability", async () => {
  const requests: string[] = [];
  const client: VmsBallotClient = { requestTimeoutMs: 100,
    async cast(input) { requests.push(decodeJwt(input.token).sub!); return { kind: "retry", errorCode: "lock_unavailable" }; },
    async withdraw() { return { kind: "success", operation: "withdraw", status: 204 }; },
  };
  const identities = [cast, { ...cast, unitId: randomUUID() }, { ...cast, userId: randomUUID() }];
  const seen: object[] = [];
  const service = createBallotActionService({ client, now: () => now,
    signer: createVmsUserTokenSigner({ privateKeyBase64, now: () => now }),
    authorize: async (input) => { seen.push({ ...input }); return { closesAt: new Date(now.getTime() + 600_000) }; },
  });
  for (const action of identities) assert.equal((await service.act(action)).kind, "retry");
  assert.deepEqual(seen, identities.map(({ userId, motionId, unitId }) => ({ userId, motionId, unitId })));
  assert.deepEqual(requests, identities.map((action) => action.userId));
});

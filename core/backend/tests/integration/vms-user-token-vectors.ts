import { randomUUID } from "node:crypto";

import { decodeJwt } from "jose";

import { createVmsUserTokenSigner } from "../../src/modules/motions/vms-user-token";

// Private synthetic token stream for the companion provider-compatibility probe.
// Pipe directly into it; do not publish this stream as a CI/app log or artifact.
async function main(): Promise<void> {
  if (process.env.VMS_USER_TOKEN_TEST_ONLY !== "true") throw new Error("The capability probe requires VMS_USER_TOKEN_TEST_ONLY=true");
  const key = process.env.VMS_INTEGRATION_USER_PRIVATE_KEY_BASE64;
  if (!key) throw new Error("The probe requires a synthetic VMS_INTEGRATION_USER_PRIVATE_KEY_BASE64");
  const userId = randomUUID();
  const now = new Date("2026-10-07T12:00:00.000Z");
  const signer = createVmsUserTokenSigner({ privateKeyBase64: key, now: () => now });
  const cases = [];
  for (const [name, milliseconds] of [
    ["maximum-lifetime", 600_000], ["close-bound", 120_000],
    ["last-15-seconds", 15_000], ["last-second", 1_000], ["fractional-close", 1_999],
  ] as const) {
    const closesAt = new Date(now.getTime() + milliseconds);
    const token = await signer.issueForMotion({ userId, closesAt });
    const payload = decodeJwt(token);
    cases.push({ name, token, issuedMilliseconds: now.getTime(),
      effectiveDeadlineMilliseconds: (payload.exp! + 30) * 1_000,
      closesAtMilliseconds: closesAt.getTime(), nominallyExpired: payload.exp! < payload.iat! });
  }
  process.stdout.write(JSON.stringify({ userId, cases }));
}

void main().catch(() => {
  process.stderr.write("Synthetic VMS user-token vector generation failed\n");
  process.exitCode = 1;
});

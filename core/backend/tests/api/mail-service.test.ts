import assert from "node:assert/strict";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { test } from "node:test";

import { parseEnvironment } from "../../src/config/environment";
import { createAddressLimiter } from "../../src/modules/mail/address-limiter";
import { mailPurposes, type MailContentByPurpose, type MailPurpose, type MailSendOutcome } from "../../src/modules/mail/contract";
import { createMailLinks } from "../../src/modules/mail/links";
import { createMailService } from "../../src/modules/mail/service";
import { createSmtpTransport, type OutgoingMail, type SmtpTransport } from "../../src/modules/mail/smtp-transport";
import { renderMail } from "../../src/modules/mail/templates";

const origin = "https://agora.example:8443";
const links = createMailLinks(origin);
const token = "A".repeat(42) + "A";
const later = new Date("2026-11-04T10:00:00Z");

const samples: MailContentByPurpose = {
  "verify-email": { token, expiresAt: later },
  "reset-password": { token, expiresAt: later },
  "invite-existing-account": { token, expiresAt: later, organizationName: "Tower <b>&</b> Co" },
  "invite-new-address": { token, expiresAt: later, organizationName: "Tower <b>&</b> Co" },
  "export-done": { exportedAt: later },
  "account-erased": { erasedAt: later },
};
const content = <P extends MailPurpose>(purpose: P): MailContentByPurpose[P] => samples[purpose];

interface Logged { level: string; fields: Record<string, unknown>; message: string }

function recordingLogger(lines: Logged[]) {
  return {
    info: (fields: Record<string, unknown>, message: string) => lines.push({ level: "info", fields, message }),
    warn: (fields: Record<string, unknown>, message: string) => lines.push({ level: "warn", fields, message }),
    error: (fields: Record<string, unknown>, message: string) => lines.push({ level: "error", fields, message }),
  };
}

function scriptedTransport(outcomes: MailSendOutcome[], seen: OutgoingMail[] = []): SmtpTransport {
  return {
    async sendOnce(mail) {
      seen.push(mail);
      const next = outcomes.shift();
      assert.ok(next, "transport called more often than scripted");
      return next;
    },
  };
}

function service(transport: SmtpTransport, lines: Logged[] = [], sleeps: number[] = [], limit = 3) {
  return createMailService({
    transport,
    limiter: createAddressLimiter({ limit, windowSeconds: 900 }),
    links,
    retryDelaysMs: [2000, 5000],
    logger: recordingLogger(lines),
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
    },
  });
}

test("the limiter allows `limit` mails per address per window, then names the wait", () => {
  let now = 1_000_000;
  const limiter = createAddressLimiter({ limit: 3, windowSeconds: 900, now: () => now });

  for (let index = 0; index < 3; index += 1) assert.deepEqual(limiter.take("alice@example.com"), { allowed: true });
  now += 60_000;
  assert.deepEqual(limiter.take("alice@example.com"), { allowed: false, retryAfterSeconds: 840 });
  assert.deepEqual(limiter.take("bob@example.com"), { allowed: true });

  now += 840_000;
  assert.deepEqual(limiter.take("alice@example.com"), { allowed: true });
});

test("a full limiter refuses new addresses, keeps counting known ones, and frees them after the window", () => {
  let now = 1_000_000;
  const limiter = createAddressLimiter({ limit: 3, windowSeconds: 900, maxTrackedAddresses: 2, now: () => now });

  assert.deepEqual(limiter.take("a@example.com"), { allowed: true });
  assert.deepEqual(limiter.take("b@example.com"), { allowed: true });
  assert.deepEqual(limiter.take("c@example.com"), { allowed: false, retryAfterSeconds: 900 });
  assert.deepEqual(limiter.take("a@example.com"), { allowed: true });

  now += 900_000;
  assert.deepEqual(limiter.take("c@example.com"), { allowed: true });
});

test("reserve shares one budget per normalised address and refuses malformed ones", () => {
  const mail = service(scriptedTransport([]));

  assert.equal(mail.reserve("Alice@Example.com", "verify-email").kind, "reserved");
  assert.equal(mail.reserve(" alice@example.com ", "reset-password").kind, "reserved");
  assert.equal(mail.reserve("ALICE@EXAMPLE.COM", "verify-email").kind, "reserved");
  const refused = mail.reserve("alice@example.com", "verify-email");
  assert.equal(refused.kind, "limited");
  assert.equal(refused.kind === "limited" && refused.retryAfterSeconds > 0, true);

  assert.deepEqual(mail.reserve("not an address", "verify-email"), { kind: "invalid-address" });
  assert.deepEqual(mail.reserve(`${"a".repeat(250)}@example.com`, "verify-email"), { kind: "invalid-address" });
});

test("send mails the reserved address, once per reservation", async () => {
  const seen: OutgoingMail[] = [];
  const mail = service(scriptedTransport([{ kind: "accepted" }], seen));
  const reserved = mail.reserve("Alice@Example.com", "verify-email");
  assert.equal(reserved.kind, "reserved");
  if (reserved.kind !== "reserved") return;

  assert.deepEqual(await mail.send(reserved.reservation, { token, expiresAt: later }), { kind: "accepted" });
  assert.equal(seen[0].to, "alice@example.com");
  assert.equal(seen[0].deliveryId, reserved.reservation.deliveryId);

  await assert.rejects(mail.send(reserved.reservation, { token, expiresAt: later }), /unknown or already used/u);
  await assert.rejects(
    mail.send({ deliveryId: reserved.reservation.deliveryId, purpose: "verify-email" }, { token, expiresAt: later }),
    /unknown or already used/u,
  );
});

test("send retries only retryable outcomes, with the configured waits and the same mail", async () => {
  const cases: Array<{ script: MailSendOutcome[]; calls: number; sleeps: number[]; result: MailSendOutcome }> = [
    { script: [{ kind: "accepted" }], calls: 1, sleeps: [], result: { kind: "accepted" } },
    {
      script: [{ kind: "retryable", reason: "timeout" }, { kind: "retryable", reason: "smtp-temporary" }, { kind: "accepted" }],
      calls: 3, sleeps: [2000, 5000], result: { kind: "accepted" },
    },
    {
      script: [{ kind: "retryable", reason: "connection-failed" }, { kind: "retryable", reason: "connection-failed" }, { kind: "retryable", reason: "connection-failed" }],
      calls: 3, sleeps: [2000, 5000], result: { kind: "retryable", reason: "connection-failed" },
    },
    { script: [{ kind: "unknown", reason: "no-final-reply" }], calls: 1, sleeps: [], result: { kind: "unknown", reason: "no-final-reply" } },
    { script: [{ kind: "operator-required", reason: "smtp-rejected" }], calls: 1, sleeps: [], result: { kind: "operator-required", reason: "smtp-rejected" } },
    {
      script: [{ kind: "retryable", reason: "timeout" }, { kind: "operator-required", reason: "smtp-auth" }],
      calls: 2, sleeps: [2000], result: { kind: "operator-required", reason: "smtp-auth" },
    },
  ];

  for (const { script, calls, sleeps, result } of cases) {
    const seen: OutgoingMail[] = [];
    const waited: number[] = [];
    const mail = service(scriptedTransport([...script], seen), [], waited);
    const reserved = mail.reserve("alice@example.com", "reset-password");
    if (reserved.kind !== "reserved") throw new Error("not reserved");

    assert.deepEqual(await mail.send(reserved.reservation, { token, expiresAt: later }), result);
    assert.equal(seen.length, calls);
    assert.deepEqual(waited, sleeps);
    assert.equal(new Set(seen.map((sent) => sent.text)).size, 1, "every attempt carries the same link");
  }
});

test("log lines never carry the address, the token or the link", async () => {
  const lines: Logged[] = [];
  const mail = service(
    scriptedTransport([{ kind: "retryable", reason: "timeout" }, { kind: "unknown", reason: "no-final-reply" }, { kind: "operator-required", reason: "smtp-rejected" }]),
    lines,
    [],
    1,
  );
  const first = mail.reserve("secret.person@example.com", "verify-email");
  const second = mail.reserve("other.person@example.com", "reset-password");
  if (first.kind !== "reserved" || second.kind !== "reserved") throw new Error("not reserved");
  await mail.send(first.reservation, { token, expiresAt: later });
  await mail.send(second.reservation, { token, expiresAt: later });
  mail.reserve("secret.person@example.com", "verify-email");

  const written = JSON.stringify(lines);
  // Control: the lines exist and name the deliveries, so an empty log cannot pass.
  assert.equal(lines.length >= 4, true);
  assert.match(written, new RegExp(first.reservation.deliveryId, "u"));
  for (const secret of ["secret.person", "other.person", "example.com", token, "https://", origin]) {
    assert.equal(written.includes(secret), false, `log holds ${secret}`);
  }
});

test("every purpose renders a subject, a text and an HTML part with no outside resources", () => {
  for (const purpose of mailPurposes) {
    const rendered = renderMail(purpose, content(purpose), links);
    assert.ok(rendered.subject.length > 0);
    assert.ok(rendered.text.includes("-- Agora"));
    assert.doesNotMatch(rendered.html, /<img|<script|<link|src=|style=|url\(/iu);
    assert.doesNotMatch(rendered.html, /<b>&<\/b>/u);
    const urls = [...rendered.text.matchAll(/https?:\/\/\S+/gu)].map((match) => match[0]);
    for (const url of urls) assert.ok(url.startsWith(`${origin}/`), `${purpose}: ${url}`);
  }

  assert.ok(renderMail("verify-email", content("verify-email"), links).text.includes(`${origin}/verify-email#token=${token}`));
  assert.ok(renderMail("reset-password", content("reset-password"), links).text.includes(`${origin}/reset-password#token=${token}`));
  assert.ok(renderMail("invite-existing-account", content("invite-existing-account"), links).text.includes(`${origin}/join?invite=${token}`));
  assert.ok(renderMail("invite-new-address", content("invite-new-address"), links).text.includes(`${origin}/register?invite=${token}`));
  assert.ok(renderMail("invite-new-address", content("invite-new-address"), links).html.includes("Tower &lt;b&gt;&amp;&lt;/b&gt; Co"));
  assert.doesNotMatch(renderMail("account-erased", content("account-erased"), links).text, /https?:/u);
});

test("links keep only the origin of the configured value", () => {
  assert.equal(createMailLinks("https://agora.example/").verifyEmail("t"), "https://agora.example/verify-email#token=t");
});

test("environment: mail defaults, and the settings it refuses", () => {
  const base = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://localhost/agora_test",
    CORE_ACCESS_TOKEN_SECRET: Buffer.from("cc087239eb93e3081173a77d0b79526fed408d08539c0adb3d9df41e6511893b").toString("base64"),
  };
  const defaults = parseEnvironment(base);
  assert.equal(defaults.SMTP_HOST, "mailpit");
  assert.equal(defaults.SMTP_PORT, 1025);
  assert.equal(defaults.SMTP_SECURE, false);
  assert.equal(defaults.PUBLIC_APP_ORIGIN, "https://localhost:8443");
  assert.deepEqual(defaults.MAIL_RETRY_DELAYS_MS, [2000, 5000]);
  assert.equal(defaults.MAIL_SEND_TIMEOUT_MS, 10_000);
  assert.equal(defaults.MAIL_ADDRESS_LIMIT, 3);
  assert.equal(defaults.MAIL_ADDRESS_WINDOW_SECONDS, 900);
  assert.deepEqual(parseEnvironment({ ...base, MAIL_RETRY_DELAYS_MS: "" }).MAIL_RETRY_DELAYS_MS, []);

  const production = { ...base, NODE_ENV: "production" };
  assert.throws(() => parseEnvironment(production), /PUBLIC_APP_ORIGIN: is required in production/u);
  assert.throws(() => parseEnvironment({ ...production, PUBLIC_APP_ORIGIN: "http://agora.example" }), /must use https/u);
  assert.throws(() => parseEnvironment({ ...base, PUBLIC_APP_ORIGIN: "https://agora.example/app" }), /origin only/u);
  assert.throws(() => parseEnvironment({ ...base, SMTP_USER: "agora" }), /set together/u);
  assert.throws(() => parseEnvironment({ ...base, MAIL_RETRY_DELAYS_MS: "1000,soon" }), /MAIL_RETRY_DELAYS_MS/u);
  assert.equal(parseEnvironment({ ...production, PUBLIC_APP_ORIGIN: "https://agora.example" }).PUBLIC_APP_ORIGIN, "https://agora.example");
  assert.equal(createMailLinks(parseEnvironment({ ...production, PUBLIC_APP_ORIGIN: "https://agora.example:443" }).PUBLIC_APP_ORIGIN).home(), "https://agora.example/");
  assert.throws(() => parseEnvironment({ ...base, PUBLIC_APP_ORIGIN: "https://agora.example:443/app" }), /origin only/u);
  assert.equal(createMailLinks(parseEnvironment({ ...production, PUBLIC_APP_ORIGIN: "https://agora.example:8443" }).PUBLIC_APP_ORIGIN).home(), "https://agora.example:8443/");
});

// A minimal SMTP server whose replies each test chooses.
type Mode = "ok" | "rcpt-451" | "rcpt-550" | "auth-535" | "no-greeting" | "drop-at-greeting" | "drop-at-data" | "drop-after-body" | "hang-after-body";

async function fakeSmtp(mode: Mode): Promise<{ port: number; received: string[]; close: () => Promise<void> }> {
  const received: string[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    let inData = false;
    let body = "";
    const reply = (text: string) => socket.write(`${text}\r\n`);
    if (mode === "drop-at-greeting") {
      socket.destroy();
      return;
    }
    if (mode !== "no-greeting") reply("220 fake ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line !== ".") { body += `${line}\n`; continue; }
          inData = false;
          received.push(body);
          if (mode === "drop-after-body") socket.destroy();
          else if (mode !== "hang-after-body") reply("250 queued");
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO") reply(mode === "auth-535" ? "250-fake\r\n250 AUTH PLAIN LOGIN" : "250 fake");
        else if (verb === "AUTH") reply("535 authentication failed");
        else if (verb === "MAIL") reply("250 ok");
        else if (verb === "RCPT") reply(mode === "rcpt-451" ? "451 try later" : mode === "rcpt-550" ? "550 no such user" : "250 ok");
        else if (verb === "DATA" && mode === "drop-at-data") socket.destroy();
        else if (verb === "DATA") { inData = true; reply("354 go ahead"); }
        else if (verb === "QUIT") { reply("221 bye"); socket.end(); }
        else reply("502 not implemented");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    received,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const outgoing: OutgoingMail = {
  deliveryId: "0b8f3a8e-4a57-4b39-8f53-7e2b5a8a1c11",
  to: "alice@example.com",
  ...renderMail("verify-email", { token, expiresAt: later }, links),
};

for (const [mode, expected, auth] of [
  ["ok", { kind: "accepted" }, false],
  ["rcpt-451", { kind: "retryable", reason: "smtp-temporary" }, false],
  ["rcpt-550", { kind: "operator-required", reason: "smtp-rejected" }, false],
  ["auth-535", { kind: "operator-required", reason: "smtp-auth" }, true],
  ["no-greeting", { kind: "retryable", reason: "timeout" }, false],
  ["drop-at-greeting", { kind: "retryable", reason: "connection-failed" }, false],
  ["drop-at-data", { kind: "unknown", reason: "no-final-reply" }, false],
  ["drop-after-body", { kind: "unknown", reason: "no-final-reply" }, false],
  ["hang-after-body", { kind: "unknown", reason: "no-final-reply" }, false],
] as Array<[Mode, MailSendOutcome, boolean]>) {
  test(`SMTP transport: ${mode} gives ${expected.kind}${"reason" in expected ? ` (${expected.reason})` : ""}`, async () => {
    const server = await fakeSmtp(mode);
    try {
      const transport = createSmtpTransport({
        host: "127.0.0.1",
        port: server.port,
        secure: false,
        ...(auth ? { user: "agora", password: "wrong" } : {}),
        from: "Agora <no-reply@agora.localhost>",
        timeoutMs: 600,
      });
      assert.deepEqual(await transport.sendOnce(outgoing), expected);
      if (mode === "ok") {
        assert.match(server.received[0], /^To: alice@example\.com$/mu);
        assert.match(server.received[0], new RegExp(`^Message-ID: <${outgoing.deliveryId}@agora\\.mail>$`, "mu"));
        assert.match(server.received[0], new RegExp(`^X-Agora-Delivery-Id: ${outgoing.deliveryId}$`, "imu"));
      }
    } finally {
      await server.close();
    }
  });
}

test("SMTP transport: nothing listening gives retryable (connection-failed)", async () => {
  const server = await fakeSmtp("ok");
  const port = server.port;
  await server.close();
  const transport = createSmtpTransport({
    host: "127.0.0.1", port, secure: false, from: "Agora <no-reply@agora.localhost>", timeoutMs: 600,
  });
  assert.deepEqual(await transport.sendOnce(outgoing), { kind: "retryable", reason: "connection-failed" });
});

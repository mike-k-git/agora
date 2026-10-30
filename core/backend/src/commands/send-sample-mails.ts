import { randomBytes } from "node:crypto";

import { getEnvironment } from "../config/environment";
import { mailPurposes, type MailContentByPurpose, type MailPurpose } from "../modules/mail/contract";
import { createMailServiceFromEnvironment } from "../modules/mail/setup";

// Sends one mail of every purpose through the configured SMTP server, to
// <local>+<purpose>@<domain>, so each lands in its own budget. The tokens are
// random and match no account: the mails show the content and the links, no
// link works. Prints "<purpose> <deliveryId> <outcome> [reason]" per mail and
// exits 1 unless all were accepted.
//
// Usage: send-sample-mails <address>

function line(level: string, fields: Record<string, unknown>, message: string): void {
  process.stderr.write(`${JSON.stringify({ level, ...fields, msg: message })}\n`);
}

function sampleContent(purpose: MailPurpose, now: Date): MailContentByPurpose[MailPurpose] {
  const token = randomBytes(32).toString("base64url");
  const inHours = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
  switch (purpose) {
    case "verify-email":
      return { token, expiresAt: inHours(24) };
    case "reset-password":
      return { token, expiresAt: inHours(0.5) };
    case "invite-existing-account":
    case "invite-new-address":
      return { token, expiresAt: inHours(24 * 7), organizationName: "Sample Building <Agora>" };
    case "export-done":
      return { exportedAt: now };
    case "account-erased":
      return { erasedAt: now };
  }
}

async function main(argv: string[]): Promise<number> {
  const address = argv[0] ?? "";
  const at = address.lastIndexOf("@");
  if (argv.length !== 1 || at < 1) {
    process.stderr.write("usage: send-sample-mails <address>\n");
    return 2;
  }

  const mail = createMailServiceFromEnvironment(getEnvironment(), {
    info: (fields, message) => line("info", fields, message),
    warn: (fields, message) => line("warn", fields, message),
    error: (fields, message) => line("error", fields, message),
  });
  const now = new Date();
  let failures = 0;

  for (const purpose of mailPurposes) {
    const recipient = `${address.slice(0, at)}+${purpose}${address.slice(at)}`;
    const reserved = mail.reserve(recipient, purpose);
    if (reserved.kind !== "reserved") {
      process.stdout.write(`${purpose} - ${reserved.kind}\n`);
      failures += 1;
      continue;
    }
    const outcome = await mail.send(reserved.reservation, sampleContent(purpose, now));
    process.stdout.write(
      `${purpose} ${reserved.reservation.deliveryId} ${outcome.kind}${"reason" in outcome ? ` ${outcome.reason}` : ""}\n`,
    );
    if (outcome.kind !== "accepted") failures += 1;
  }
  return failures === 0 ? 0 : 1;
}

void main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  // Only settings checks and misuse throw (SMTP trouble is an outcome), and
  // their messages name variables, never values.
  (error: unknown) => {
    process.stderr.write(`send-sample-mails failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
    process.exitCode = 1;
  },
);

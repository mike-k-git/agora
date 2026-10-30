// The mail service's whole surface for Core: reserve an address, then send one
// mail to it. Everything behind these types (limits, templates, links, SMTP,
// retries) belongs to this module. docs/mail-service.md says what the calling
// route does with each result.

export const mailPurposes = [
  "verify-email",
  "reset-password",
  "invite-existing-account",
  "invite-new-address",
  "export-done",
  "account-erased",
] as const;
export type MailPurpose = (typeof mailPurposes)[number];

// What each purpose needs from Core. Tokens are the plaintext tokens the caller
// just issued; this module puts them in a link and never stores or logs them.
export interface MailContentByPurpose {
  "verify-email": { token: string; expiresAt: Date };
  "reset-password": { token: string; expiresAt: Date };
  "invite-existing-account": { token: string; expiresAt: Date; organizationName: string };
  "invite-new-address": { token: string; expiresAt: Date; organizationName: string };
  "export-done": { exportedAt: Date };
  "account-erased": { erasedAt: Date };
}

// Returned by reserve(). The recipient comes from here, never from send(), so
// only an address that passed the limit can receive a mail. Use it once.
export interface MailReservation<P extends MailPurpose = MailPurpose> {
  readonly deliveryId: string;
  readonly purpose: P;
}

export type MailReservationResult<P extends MailPurpose = MailPurpose> =
  | { kind: "reserved"; reservation: MailReservation<P> }
  | { kind: "limited"; reason: "address-limit"; retryAfterSeconds: number }
  | { kind: "invalid-address" };

// The four outcomes of #218's port, each with the cause that led to it.
// accepted means the SMTP server (Mailpit in the stack) took the message, not
// that anyone read it.
export type MailRetryableReason = "connection-failed" | "timeout" | "smtp-temporary";
export type MailUnknownReason = "no-final-reply";
export type MailOperatorReason = "smtp-rejected" | "smtp-auth" | "unexpected";

export type MailSendOutcome =
  | { kind: "accepted" }
  | { kind: "retryable"; reason: MailRetryableReason }
  | { kind: "unknown"; reason: MailUnknownReason }
  | { kind: "operator-required"; reason: MailOperatorReason };

export interface MailService {
  // Counts one mail against the address's budget. Call it before issuing a
  // new link, for every request, whether or not an account exists.
  reserve<P extends MailPurpose>(recipient: string, purpose: P): MailReservationResult<P>;
  // Sends after the commit, outside every database lock. Retries with the same
  // content; resolves within the configured budget and never throws for SMTP
  // trouble. Throws only on misuse (reservation reused or from another service).
  send<P extends MailPurpose>(
    reservation: MailReservation<P>,
    content: MailContentByPurpose[P],
  ): Promise<MailSendOutcome>;
}

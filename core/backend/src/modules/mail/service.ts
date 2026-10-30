import { randomUUID } from "node:crypto";
import { setTimeout as sleepFor } from "node:timers/promises";

import { z } from "zod";

import type {
  MailContentByPurpose,
  MailPurpose,
  MailReservation,
  MailReservationResult,
  MailSendOutcome,
  MailService,
} from "./contract";
import type { AddressLimiter } from "./address-limiter";
import type { MailLinks } from "./links";
import type { SmtpTransport } from "./smtp-transport";
import { renderMail } from "./templates";

// Same normalisation as registration (auth/routes.ts), so one person has one
// budget however they type the address.
const addressSchema = z.string().trim().toLowerCase().email().max(255);

interface MailLogger {
  info(object: Record<string, unknown>, message: string): void;
  warn(object: Record<string, unknown>, message: string): void;
  error(object: Record<string, unknown>, message: string): void;
}

export interface MailServiceDependencies {
  transport: SmtpTransport;
  limiter: AddressLimiter;
  links: MailLinks;
  // Waits before the 2nd, 3rd, ... attempt; attempts = delays + 1.
  retryDelaysMs: readonly number[];
  logger: MailLogger;
  sleep?: (milliseconds: number) => Promise<unknown>;
}

// Log lines name the delivery, never the address, the link or the content.
export function createMailService(dependencies: MailServiceDependencies): MailService {
  const sleep = dependencies.sleep ?? sleepFor;
  const pending = new WeakMap<MailReservation, { recipient: string }>();

  return {
    reserve<P extends MailPurpose>(recipient: string, purpose: P): MailReservationResult<P> {
      const parsed = addressSchema.safeParse(recipient);
      if (!parsed.success) return { kind: "invalid-address" };

      const decision = dependencies.limiter.take(parsed.data);
      if (!decision.allowed) {
        dependencies.logger.info({ purpose, retryAfterSeconds: decision.retryAfterSeconds }, "Mail refused by the address limit");
        return { kind: "limited", reason: "address-limit", retryAfterSeconds: decision.retryAfterSeconds };
      }

      const reservation: MailReservation<P> = Object.freeze({ deliveryId: randomUUID(), purpose });
      pending.set(reservation, { recipient: parsed.data });
      return { kind: "reserved", reservation };
    },

    async send<P extends MailPurpose>(
      reservation: MailReservation<P>,
      content: MailContentByPurpose[P],
    ): Promise<MailSendOutcome> {
      const entry = pending.get(reservation);
      if (entry === undefined) {
        throw new Error("Mail reservation is unknown or already used");
      }
      pending.delete(reservation);

      const { deliveryId, purpose } = reservation;
      const mail = { deliveryId, to: entry.recipient, ...renderMail(purpose, content, dependencies.links) };
      const attempts = dependencies.retryDelaysMs.length + 1;
      let outcome: MailSendOutcome = { kind: "operator-required", reason: "unexpected" };

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (attempt > 1) await sleep(dependencies.retryDelaysMs[attempt - 2]);
        outcome = await dependencies.transport.sendOnce(mail);
        const fields = { deliveryId, purpose, attempt, outcome: outcome.kind, ...("reason" in outcome ? { reason: outcome.reason } : {}) };

        if (outcome.kind === "accepted") {
          dependencies.logger.info(fields, "Mail accepted by the SMTP server");
          return outcome;
        }
        if (outcome.kind === "unknown") {
          dependencies.logger.warn(fields, "Mail outcome unknown; not retried");
          return outcome;
        }
        if (outcome.kind === "operator-required") {
          dependencies.logger.error(fields, "Mail not sent; needs the operator");
          return outcome;
        }
        dependencies.logger.warn(fields, attempt < attempts ? "Mail attempt failed; retrying" : "Mail not sent; retries used up");
      }
      return outcome;
    },
  };
}

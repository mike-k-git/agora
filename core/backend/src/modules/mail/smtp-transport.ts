import MailComposer from "nodemailer/lib/mail-composer";
import SMTPConnection from "nodemailer/lib/smtp-connection";

import type { MailSendOutcome } from "./contract";
import type { RenderedMail } from "./templates";

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
  timeoutMs: number;
}

export interface OutgoingMail extends RenderedMail {
  deliveryId: string;
  to: string;
}

// One SMTP attempt. Resolves with an outcome and never throws: errors carry
// addresses and server text, so nothing from them leaves this function.
export interface SmtpTransport {
  sendOnce(mail: OutgoingMail): Promise<MailSendOutcome>;
}

// "connect" covers the TCP/TLS connection, the greeting and the login; nothing
// of the message has left yet, so a retry cannot duplicate it. "send" covers
// the envelope, the body and the final reply. nodemailer reports a dropped
// connection or a timeout as command "CONN" whatever the step, so the step is
// tracked here: in "send" such a failure may come after the server took the
// mail, and the outcome is unknown.
type Step = "connect" | "send";

interface SmtpError {
  code?: unknown;
  responseCode?: unknown;
}

const networkCodes = new Set(["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNREFUSED", "ECONNRESET"]);

export function classifySmtpError(error: unknown, step: Step): MailSendOutcome {
  const { code, responseCode } = (typeof error === "object" && error !== null ? error : {}) as SmtpError;

  if (code === "EAUTH" || code === "ENOAUTH") return { kind: "operator-required", reason: "smtp-auth" };
  if (typeof responseCode === "number") {
    if (responseCode >= 400 && responseCode < 500) return { kind: "retryable", reason: "smtp-temporary" };
    if (responseCode >= 500 && responseCode < 600) return { kind: "operator-required", reason: "smtp-rejected" };
  }
  if (typeof code === "string" && networkCodes.has(code)) {
    if (step === "send") return { kind: "unknown", reason: "no-final-reply" };
    return code === "ETIMEDOUT" ? { kind: "retryable", reason: "timeout" } : { kind: "retryable", reason: "connection-failed" };
  }
  return { kind: "operator-required", reason: "unexpected" };
}

export function createSmtpTransport(settings: SmtpSettings): SmtpTransport {
  const auth =
    settings.user !== undefined && settings.password !== undefined
      ? { user: settings.user, pass: settings.password }
      : undefined;

  return {
    async sendOnce(mail) {
      const node = new MailComposer({
        from: settings.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        messageId: `<${mail.deliveryId}@agora.mail>`,
        headers: { "X-Agora-Delivery-Id": mail.deliveryId },
        disableFileAccess: true,
        disableUrlAccess: true,
      }).compile();
      const message = await node.build();
      const envelope = node.getEnvelope();

      const connection = new SMTPConnection({
        host: settings.host,
        port: settings.port,
        secure: settings.secure,
        connectionTimeout: settings.timeoutMs,
        greetingTimeout: settings.timeoutMs,
        socketTimeout: settings.timeoutMs,
        logger: false,
        debug: false,
      });

      return new Promise<MailSendOutcome>((resolve) => {
        let step: Step = "connect";
        let settled = false;
        const finish = (outcome: MailSendOutcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          connection.close();
          resolve(outcome);
        };
        // The socket timeouts reset on every byte; this caps the whole attempt.
        const timer = setTimeout(
          () => finish(step === "connect" ? { kind: "retryable", reason: "timeout" } : { kind: "unknown", reason: "no-final-reply" }),
          settings.timeoutMs,
        );

        const send = () => {
          step = "send";
          connection.send(envelope, message, (error) => {
            if (error) {
              finish(classifySmtpError(error, step));
              return;
            }
            connection.quit();
            finish({ kind: "accepted" });
          });
        };

        connection.on("error", (error: unknown) => finish(classifySmtpError(error, step)));
        connection.connect((error) => {
          if (error) {
            finish(classifySmtpError(error, step));
            return;
          }
          if (auth === undefined) {
            send();
            return;
          }
          connection.login(auth, (loginError) => {
            if (loginError) finish(classifySmtpError(loginError, step));
            else send();
          });
        });
      });
    },
  };
}

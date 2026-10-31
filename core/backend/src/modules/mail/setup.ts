import type { Environment } from "../../config/environment";
import { createAddressLimiter } from "./address-limiter";
import type { MailService } from "./contract";
import { createMailLinks } from "./links";
import { createMailService, type MailServiceDependencies } from "./service";
import { createSmtpTransport } from "./smtp-transport";

export function createMailServiceFromEnvironment(
  environment: Environment,
  logger: MailServiceDependencies["logger"],
): MailService {
  return createMailService({
    transport: createSmtpTransport({
      host: environment.SMTP_HOST,
      port: environment.SMTP_PORT,
      secure: environment.SMTP_SECURE,
      user: environment.SMTP_USER,
      password: environment.SMTP_PASSWORD,
      from: environment.MAIL_FROM,
      timeoutMs: environment.MAIL_SEND_TIMEOUT_MS,
    }),
    limiter: createAddressLimiter({
      limit: environment.MAIL_ADDRESS_LIMIT,
      windowSeconds: environment.MAIL_ADDRESS_WINDOW_SECONDS,
    }),
    links: createMailLinks(environment.PUBLIC_APP_ORIGIN),
    retryDelaysMs: environment.MAIL_RETRY_DELAYS_MS,
    logger,
  });
}

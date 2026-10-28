import type { MailService } from "../mail/contract";
import type { ErasedAccountNoticeContext } from "./repository";

export type PreparedAccountErasureNotice = (
  committed: ErasedAccountNoticeContext,
) => void;
export interface AccountErasureNotices {
  prepare(recipient: string | null): PreparedAccountErasureNotice | undefined;
}

/** Best-effort action notice, not another mail adapter or durable queue.
 * The existing mail service owns templates, limits, SMTP and safe retries.
 */
export function createAccountErasureNotices({ mail, logger }: {
  mail: MailService;
  logger: { error(fields: object, message: string): void };
}): AccountErasureNotices {
  function failed() {
    try {
      logger.error(
        { errorCode: "account_erasure_notice_failed" },
        "Account erasure notice could not be completed",
      );
    } catch {
      // Logging cannot change an authorized erasure or leak a raw error.
    }
  }
  return {
    prepare(recipient) {
      if (recipient === null) return undefined;
      try {
        const reserved = mail.reserve(recipient, "account-erased");
        if (reserved.kind !== "reserved") return undefined;
        const reservation = reserved.reservation;
        let used = false;
        return (committed) => {
          if (used) return;
          used = true;
          // A later address change must not send to the preflight address. Skip
          // the notice, not the erasure, if its locked recipient changed.
          if (committed.recipient !== recipient) return;
          const erasedAt = new Date(committed.erasedAt.getTime());
          if (!Number.isFinite(erasedAt.getTime())) {
            failed();
            return;
          }
          // Run only after the repository transaction resolves. Never await SMTP
          // on the request path, and contain both synchronous throws and rejected
          // promises. Outcomes/retries are already handled/logged by #273.
          void Promise.resolve()
            .then(() => mail.send(reservation, { erasedAt }))
            .catch(failed);
        };
      } catch {
        failed();
        return undefined;
      }
    },
  };
}

import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import type { PasswordService } from "./password";
import type { AccountErasureRepository } from "./repository";
import type {
  AccountErasureNotices,
  PreparedAccountErasureNotice,
} from "./account-erasure-notice";

export interface AccountErasureService {
  erase(userId: string, password: string): Promise<void>;
}

interface AccountErasureServiceDependencies {
  repository: AccountErasureRepository;
  passwords: PasswordService;
  createId?: () => string;
  notices?: AccountErasureNotices;
}

export class AccountErasureAuthorizationError extends ApplicationError {
  constructor() {
    super({
      detail: "Account erasure could not be authorized.",
      statusCode: 401,
    });
    this.name = "AccountErasureAuthorizationError";
  }
}

export function createAccountErasureService({
  repository,
  passwords,
  createId = randomUUID,
  notices,
}: AccountErasureServiceDependencies): AccountErasureService {
  return {
    async erase(userId, password) {
      const credentials = await repository.findAccountErasureCredentials(userId);

      if (credentials === null || credentials.passwordHash === null) {
        await passwords.verifyDummy(password);
        throw new AccountErasureAuthorizationError();
      }

      const passwordHash = credentials.passwordHash;
      const recipient = credentials.email;
      const passwordMatches = await passwords.verify(
        passwordHash,
        password,
      );

      if (!passwordMatches) {
        throw new AccountErasureAuthorizationError();
      }

      let notify: PreparedAccountErasureNotice | undefined;
      try {
        notify = notices?.prepare(recipient);
      } catch {
        // A notice reservation cannot prevent erasure.
      }

      const result = await repository.eraseAccount({
        eventId: createId(),
        passwordHash,
        userId,
      });

      if (result === "not-authorized") {
        throw new AccountErasureAuthorizationError();
      }
      try {
        notify?.(result);
      } catch {
        // A post-commit notice cannot turn committed erasure into failure.
      }
    },
  };
}

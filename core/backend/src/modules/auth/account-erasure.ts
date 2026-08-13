import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import type { PasswordService } from "./password";
import type { AccountErasureRepository } from "./repository";

export interface AccountErasureService {
  erase(userId: string, password: string): Promise<void>;
}

interface AccountErasureServiceDependencies {
  repository: AccountErasureRepository;
  passwords: PasswordService;
  createId?: () => string;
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
}: AccountErasureServiceDependencies): AccountErasureService {
  return {
    async erase(userId, password) {
      const credentials = await repository.findAccountErasureCredentials(userId);

      if (credentials === null || credentials.passwordHash === null) {
        await passwords.verifyDummy(password);
        throw new AccountErasureAuthorizationError();
      }

      const passwordMatches = await passwords.verify(
        credentials.passwordHash,
        password,
      );

      if (!passwordMatches) {
        throw new AccountErasureAuthorizationError();
      }

      const result = await repository.eraseAccount({
        eventId: createId(),
        passwordHash: credentials.passwordHash,
        userId,
      });

      if (result === "not-authorized") {
        throw new AccountErasureAuthorizationError();
      }
    },
  };
}

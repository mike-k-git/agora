import { ApplicationError } from "../../errors/application-error";
import type { AccessTokenService } from "./access-token";
import type { PasswordService } from "./password";
import {
  EmailAlreadyExistsError,
  type AuthRepository,
} from "./repository";

export interface RegisteredUser {
  id: string;
  email: string;
}

export interface LoginResult {
  accessToken: string;
}

export interface AuthService {
  register(email: string, password: string): Promise<RegisteredUser>;
  login(email: string, password: string): Promise<LoginResult>;
  verifyAccessToken(token: string): Promise<string>;
  getCurrentUser(userId: string): Promise<RegisteredUser | null>;
}

interface AuthServiceDependencies {
  repository: AuthRepository;
  passwords: PasswordService;
  accessTokens: AccessTokenService;
}

function canonicalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function emailConflict(cause?: unknown): ApplicationError {
  return new ApplicationError({
    detail: "An account with this email already exists.",
    statusCode: 409,
    cause,
  });
}

function invalidCredentials(): ApplicationError {
  return new ApplicationError({
    detail: "Email or password is incorrect.",
    statusCode: 401,
  });
}

export function createAuthService({
  repository,
  passwords,
  accessTokens,
}: AuthServiceDependencies): AuthService {
  return {
    async register(inputEmail, password) {
      const email = canonicalizeEmail(inputEmail);
      const existingUser = await repository.findCredentialsByEmail(email);

      if (existingUser !== null) {
        throw emailConflict();
      }

      const passwordHash = await passwords.hash(password);

      try {
        const user = await repository.createPasswordUser(email, passwordHash);

        if (user.email === null) {
          throw new Error("A newly registered user must have an email");
        }

        return { id: user.id, email: user.email };
      } catch (error) {
        if (error instanceof EmailAlreadyExistsError) {
          throw emailConflict(error);
        }

        throw error;
      }
    },
    async login(inputEmail, password) {
      const email = canonicalizeEmail(inputEmail);
      const user = await repository.findCredentialsByEmail(email);

      if (user === null || user.passwordHash === null) {
        await passwords.verifyDummy(password);
        throw invalidCredentials();
      }

      const passwordMatches = await passwords.verify(
        user.passwordHash,
        password,
      );

      if (!passwordMatches) {
        throw invalidCredentials();
      }

      return { accessToken: await accessTokens.issue(user.id) };
    },
    verifyAccessToken(token) {
      return accessTokens.verify(token);
    },
    async getCurrentUser(userId) {
      const user = await repository.findPublicUserById(userId);

      if (user === null || user.email === null) {
        return null;
      }

      return { id: user.id, email: user.email };
    },
  };
}

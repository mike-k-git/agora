import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import type { AccessTokenService } from "./access-token";
import { createAccountErasureService } from "./account-erasure";
import type { PasswordService } from "./password";
import type { RefreshCredentialService } from "./refresh-credential";
import {
  EmailAlreadyExistsError,
  type AuthRepository,
  type UserMembershipRecord,
} from "./repository";

export const REFRESH_FAMILY_TTL_SECONDS = 2_592_000;

export interface RegisteredUser {
  id: string;
  email: string;
}

export interface CurrentUserMembership {
  orgId: string;
  orgName: string | null;
  orgAddress: string | null;
  isAdmin: boolean;
  unitRole: "OWNER" | "TENANT" | null;
  unit: string | null;
  unitId: string | null;
}

export interface CurrentUser {
  id: string;
  name: string | null;
  email: string;
  memberships: CurrentUserMembership[];
}

export interface TokenBundleResult {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface AuthService {
  register(email: string, password: string): Promise<RegisteredUser>;
  login(email: string, password: string): Promise<TokenBundleResult>;
  refresh(refreshToken: string): Promise<TokenBundleResult>;
  logout(refreshToken: string): Promise<void>;
  eraseAccount(userId: string, password: string): Promise<void>;
  verifyAccessToken(token: string): Promise<string>;
  getCurrentUser(userId: string): Promise<CurrentUser | null>;
}

interface AuthServiceDependencies {
  repository: AuthRepository;
  passwords: PasswordService;
  accessTokens: AccessTokenService;
  refreshCredentials: RefreshCredentialService;
  createId?: () => string;
  now?: () => Date;
}

export class RefreshCredentialReplayError extends ApplicationError {
  constructor(readonly familyId: string) {
    super({ detail: "Refresh credential is invalid.", statusCode: 401 });
    this.name = "RefreshCredentialReplayError";
  }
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

function invalidRefreshCredential(): ApplicationError {
  return new ApplicationError({
    detail: "Refresh credential is invalid.",
    statusCode: 401,
  });
}

function invalidRefreshCredentialFormat(): ApplicationError {
  return new ApplicationError({
    detail: "The request contains invalid input.",
    statusCode: 400,
  });
}

export function createAuthService({
  repository,
  passwords,
  accessTokens,
  refreshCredentials,
  createId = randomUUID,
  now = () => new Date(),
}: AuthServiceDependencies): AuthService {
  const accountErasure = createAccountErasureService({
    repository,
    passwords,
    createId,
  });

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

      const createdAt = now();
      const refreshCredential = refreshCredentials.generate();
      const refreshExpiresAt = new Date(
        createdAt.getTime() + REFRESH_FAMILY_TTL_SECONDS * 1_000,
      );

      const sessionResult = await repository.createRefreshSession({
        id: createId(),
        userId: user.id,
        familyId: createId(),
        tokenHash: refreshCredential.tokenHash,
        expiresAt: refreshExpiresAt,
        createdAt,
      });

      if (sessionResult === "invalid-user") {
        throw invalidCredentials();
      }

      return {
        accessToken: await accessTokens.issue(user.id),
        refreshToken: refreshCredential.token,
        refreshExpiresAt,
      };
    },
    async refresh(refreshToken) {
      const tokenHash = refreshCredentials.hash(refreshToken);

      if (tokenHash === null) {
        throw invalidRefreshCredentialFormat();
      }

      const successor = refreshCredentials.generate();
      const result = await repository.rotateRefreshSession({
        tokenHash,
        successor: {
          id: createId(),
          tokenHash: successor.tokenHash,
        },
      });

      if (result.kind === "invalid") {
        throw invalidRefreshCredential();
      }

      if (result.kind === "replay") {
        throw new RefreshCredentialReplayError(result.familyId);
      }

      return {
        accessToken: await accessTokens.issue(result.userId),
        refreshToken: successor.token,
        refreshExpiresAt: result.expiresAt,
      };
    },
    async logout(refreshToken) {
      const tokenHash = refreshCredentials.hash(refreshToken);

      if (tokenHash === null) {
        throw invalidRefreshCredentialFormat();
      }

      await repository.revokeRefreshFamily({ tokenHash });
    },
    eraseAccount(userId, password) {
      return accountErasure.erase(userId, password);
    },
    verifyAccessToken(token) {
      return accessTokens.verify(token);
    },
    async getCurrentUser(userId) {
      const user = await repository.findPublicUserById(userId);

      if (user === null || user.email === null) {
        return null;
      }

      const access = await repository.findUserOrganizationAccess(
        userId,
        now(),
      );

      const primaryOrder = (
        left: UserMembershipRecord,
        right: UserMembershipRecord,
      ): number => {
        const leftEnds =
          left.validTo === null
            ? Number.MAX_SAFE_INTEGER
            : left.validTo.getTime();
        const rightEnds =
          right.validTo === null
            ? Number.MAX_SAFE_INTEGER
            : right.validTo.getTime();

        return (
          rightEnds - leftEnds ||
          (left.unitNumber ?? "").localeCompare(right.unitNumber ?? "") ||
          (left.unitId ?? "").localeCompare(right.unitId ?? "")
        );
      };

      const memberships = new Map<string, CurrentUserMembership>();

      for (const membership of [...access.memberships].sort(primaryOrder)) {
        const orgId = membership.organizationId;

        if (orgId === null || memberships.has(orgId)) {
          continue;
        }

        memberships.set(orgId, {
          orgId,
          orgName: membership.organizationName,
          orgAddress: membership.organizationAddress,
          isAdmin: false,
          unitRole: membership.type,
          unit: membership.unitNumber,
          unitId: membership.unitId,
        });
      }

      for (const admin of access.admins) {
        const orgId = admin.organizationId;

        if (orgId === null) {
          continue;
        }

        const existing = memberships.get(orgId);

        if (existing === undefined) {
          memberships.set(orgId, {
            orgId,
            orgName: admin.organizationName,
            orgAddress: admin.organizationAddress,
            isAdmin: true,
            unitRole: null,
            unit: null,
            unitId: null,
          });
        } else {
          existing.isAdmin = true;
        }
      }

      const nameParts = [user.firstName, user.lastName].filter(
        (part) => part !== null && part !== "",
      );
      const name = nameParts.length === 0 ? null : nameParts.join(" ");

      return {
        id: user.id,
        name,
        email: user.email,
        memberships: [...memberships.values()].sort(
          (left, right) =>
            (left.orgName ?? "").localeCompare(right.orgName ?? "") ||
            (left.unit ?? "").localeCompare(right.unit ?? ""),
        ),
      };
    },
  };
}

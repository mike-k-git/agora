import { randomUUID } from "node:crypto";

import { Prisma, type PrismaClient } from "../../generated/prisma/client";

export interface CredentialUser {
  id: string;
  passwordHash: string | null;
}

export interface PublicUser {
  id: string;
  email: string | null;
}

export interface AuthRepository {
  createPasswordUser(email: string, passwordHash: string): Promise<PublicUser>;
  findCredentialsByEmail(email: string): Promise<CredentialUser | null>;
  findPublicUserById(userId: string): Promise<PublicUser | null>;
}

export class EmailAlreadyExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super("A user with this email already exists", options);
    this.name = "EmailAlreadyExistsError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function targetsOnlyEmail(value: unknown): boolean {
  return (
    value === "email" ||
    value === "users_email_key" ||
    (Array.isArray(value) && value.length === 1 && value[0] === "email")
  );
}

function isEmailUniqueViolation(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }

  const metadata = error.meta;

  if (!isRecord(metadata) || metadata.modelName !== "User") {
    return false;
  }

  if (targetsOnlyEmail(metadata.target)) {
    return true;
  }

  const driverError = metadata.driverAdapterError;
  const cause = isRecord(driverError) ? driverError.cause : undefined;
  const constraint = isRecord(cause) ? cause.constraint : undefined;

  return (
    isRecord(cause) &&
    cause.kind === "UniqueConstraintViolation" &&
    isRecord(constraint) &&
    targetsOnlyEmail(constraint.fields)
  );
}

export function createAuthRepository(prisma: PrismaClient): AuthRepository {
  return {
    async createPasswordUser(email, passwordHash) {
      const now = new Date();

      try {
        return await prisma.user.create({
          data: {
            id: randomUUID(),
            email,
            passwordHash,
            createdAt: now,
            updatedAt: now,
          },
          select: { id: true, email: true },
        });
      } catch (error) {
        if (isEmailUniqueViolation(error)) {
          throw new EmailAlreadyExistsError({ cause: error });
        }

        throw error;
      }
    },
    findCredentialsByEmail(email) {
      return prisma.user.findUnique({
        where: { email },
        select: { id: true, passwordHash: true },
      });
    },
    findPublicUserById(userId) {
      return prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true },
      });
    },
  };
}

import type { PrismaClient } from "../../generated/prisma/client";
import type { PasswordService } from "./password";
import { passwordSchema } from "./routes";
import { canonicalizeEmail } from "./service";

// Core grants superuser rights by id (SUPERUSER_USER_IDS, read at startup), so
// the account is created with an id chosen before Core starts. Used by the dev
// seed; the prod command passes a password typed on the server instead.

export interface SuperuserAccountInput {
  id: string;
  email: string;
  password: string;
}

// "erased": the account was deleted (pseudonymized); it can no longer sign
// in, and its id cannot be reused.
export type SuperuserAccountResult = "created" | "exists" | "erased";

// Lowercase only: Core compares SUPERUSER_USER_IDS with the id in the token,
// which is lowercase, so an id written in capitals would never be granted.
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function createSuperuserAccount(
  prisma: PrismaClient,
  passwords: PasswordService,
  input: SuperuserAccountInput,
  now: Date = new Date(),
): Promise<SuperuserAccountResult> {
  if (!UUID_PATTERN.test(input.id)) {
    throw new Error("The superuser id must be a UUID in lowercase");
  }
  const email = canonicalizeEmail(input.email);
  if (email.length === 0) {
    throw new Error("The superuser email is empty");
  }
  if (input.password.length === 0) {
    throw new Error("The superuser password is empty");
  }
  // The rule of registration and login: a password they refuse would create
  // an account nobody can sign in to.
  if (!passwordSchema.safeParse(input.password).success) {
    throw new Error("The superuser password must have 8 to 128 characters");
  }

  const existing = await prisma.user.findUnique({
    where: { id: input.id },
    select: { anonymizedAt: true },
  });
  if (existing !== null) {
    return existing.anonymizedAt === null ? "exists" : "erased";
  }

  // Never take over or rename another account: an email in use under another
  // id means the env file and the database disagree, which a person must sort out.
  const emailOwner = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (emailOwner !== null) {
    throw new Error(
      `The email ${email} belongs to account ${emailOwner.id}, not to the superuser id ${input.id}`,
    );
  }

  await prisma.user.create({
    data: {
      id: input.id,
      email,
      passwordHash: await passwords.hash(input.password),
      createdAt: now,
      updatedAt: now,
    },
  });
  return "created";
}

// Dev only: there .env.dev is the source of truth for the superuser's
// password, so a value changed there (or written again by `make init-keys`)
// replaces the stored one instead of leaving a password that cannot sign in.
// Prod never calls this. Call it after createSuperuserAccount returned "exists".
export async function resetSuperuserPassword(
  prisma: PrismaClient,
  passwords: PasswordService,
  id: string,
  password: string,
  now: Date = new Date(),
): Promise<"unchanged" | "reset"> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id },
    select: { passwordHash: true },
  });
  if (
    user.passwordHash !== null &&
    (await passwords.verify(user.passwordHash, password))
  ) {
    return "unchanged";
  }

  await prisma.user.update({
    where: { id },
    data: { passwordHash: await passwords.hash(password), updatedAt: now },
  });
  return "reset";
}

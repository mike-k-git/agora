import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import type { PasswordService } from "./password";
import { emailSchema, passwordSchema } from "./routes";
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

// The refusals below are this module's own text, naming at most the id and
// the email. Commands print only these; any other error may carry stored
// values or source lines (a Prisma error quotes the calling code), so it is
// reported with a fixed line.
export class SuperuserInputError extends Error {}

export function describeSuperuserFailure(error: unknown): string {
  if (error instanceof SuperuserInputError) return error.message;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P1001") {
    return "cannot reach the database. Check that core-db is running, then run this again.";
  }
  return "unexpected failure; its details are not printed because they may hold stored values.";
}

export async function createSuperuserAccount(
  prisma: PrismaClient,
  passwords: PasswordService,
  input: SuperuserAccountInput,
  now: Date = new Date(),
): Promise<SuperuserAccountResult> {
  if (!UUID_PATTERN.test(input.id)) {
    throw new SuperuserInputError("The superuser id must be a UUID in lowercase");
  }
  const email = canonicalizeEmail(input.email);
  if (email.length === 0) {
    throw new SuperuserInputError("The superuser email is empty");
  }
  // The rules of registration and login: an email or a password they refuse
  // would create an account nobody can sign in to.
  if (!emailSchema.safeParse(input.email).success) {
    throw new SuperuserInputError("The superuser email is not an address sign-in accepts");
  }
  if (input.password.length === 0) {
    throw new SuperuserInputError("The superuser password is empty");
  }
  if (!passwordSchema.safeParse(input.password).success) {
    throw new SuperuserInputError("The superuser password must have 8 to 128 characters");
  }

  // null: neither the id nor the email is taken
  const taken = async (): Promise<SuperuserAccountResult | null> => {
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
      throw new SuperuserInputError(
        `The email ${email} belongs to account ${emailOwner.id}, not to the superuser id ${input.id}`,
      );
    }
    return null;
  };

  const before = await taken();
  if (before !== null) return before;

  try {
    await prisma.user.create({
      data: {
        id: input.id,
        email,
        passwordHash: await passwords.hash(input.password),
        createdAt: now,
        updatedAt: now,
      },
    });
  } catch (error: unknown) {
    // Another run created the id or the email between the check and here:
    // report what it left, as if this run had come second.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const after = await taken();
      if (after !== null) return after;
    }
    throw error;
  }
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

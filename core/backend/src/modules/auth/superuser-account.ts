import type { PrismaClient } from "../../generated/prisma/client";
import type { PasswordService } from "./password";
import { canonicalizeEmail } from "./service";

// Core grants superuser rights by id (SUPERUSER_USER_IDS, read at startup), so
// the account is created with an id chosen before Core starts. Used by the dev
// seed; the prod command passes a password typed on the server instead.

export interface SuperuserAccountInput {
  id: string;
  email: string;
  password: string;
}

export type SuperuserAccountResult = "created" | "exists";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createSuperuserAccount(
  prisma: PrismaClient,
  passwords: PasswordService,
  input: SuperuserAccountInput,
  now: Date = new Date(),
): Promise<SuperuserAccountResult> {
  if (!UUID_PATTERN.test(input.id)) {
    throw new Error("The superuser id must be a UUID");
  }
  const email = canonicalizeEmail(input.email);
  if (email.length === 0) {
    throw new Error("The superuser email is empty");
  }
  if (input.password.length === 0) {
    throw new Error("The superuser password is empty");
  }

  const existing = await prisma.user.findUnique({
    where: { id: input.id },
    select: { id: true },
  });
  if (existing !== null) {
    return "exists";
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

import { randomBytes } from "node:crypto";

import {
  Algorithm,
  hash as argon2Hash,
  verify as argon2Verify,
  Version,
} from "@node-rs/argon2";

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  version: Version.V0x13,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

function assertWellFormedPassword(password: string): void {
  if (!password.isWellFormed()) {
    throw new Error("Password must be well-formed Unicode");
  }
}

export interface PasswordService {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
  verifyDummy(password: string): Promise<void>;
}

async function hashPassword(password: string): Promise<string> {
  assertWellFormedPassword(password);

  return argon2Hash(password, {
    ...ARGON2_OPTIONS,
    salt: randomBytes(16),
  });
}

export async function createPasswordService(): Promise<PasswordService> {
  const dummyHash = await hashPassword(randomBytes(32).toString("base64"));

  return {
    hash: hashPassword,
    async verify(passwordHash, password) {
      assertWellFormedPassword(password);

      try {
        return await argon2Verify(passwordHash, password);
      } catch {
        return false;
      }
    },
    async verifyDummy(password) {
      assertWellFormedPassword(password);
      await argon2Verify(dummyHash, password);
    },
  };
}

import assert from "node:assert/strict";
import { test } from "node:test";

import { Prisma, type PrismaClient } from "../../src/generated/prisma/client";
import { createOrganizationsRepository, UnitNumberExistsError } from "../../src/modules/organizations/repository";

const id = "00000000-0000-4000-8000-000000000001";
const now = new Date("2026-10-28T10:00:00Z");
function failure(meta: Record<string, unknown>, code = "P2002") {
  return new Prisma.PrismaClientKnownRequestError("private driver diagnostic", { code, clientVersion: "7.8.0", meta });
}
function repository(error: unknown) {
  // Error-translation unit seam only; genuine lifecycle/HTTP/adapter behavior is
  // exercised separately by the real-DB regression tests.
  const transaction = {
    $queryRaw: async () => [{ anonymizedAt: null, email: null, passwordHash: null }],
    unit: { create: async () => { throw error; }, update: async () => { throw error; } },
  };
  return createOrganizationsRepository({ $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(transaction) } as unknown as PrismaClient);
}
function attempt(error: unknown, operation: "create" | "update") {
  const repo = repository(error);
  return operation === "create" ? repo.createUnit(id, { id, organizationId: id, number: "1A", name: null, createdAt: now, updatedAt: now })
    : repo.updateUnit(id, id, { number: "1A", updatedAt: now });
}
const driver = (constraint: unknown, kind = "UniqueConstraintViolation") => ({ modelName: "Unit", driverAdapterError: { cause: { kind, constraint } } });

for (const operation of ["create", "update"] as const) {
  test(`unit ${operation} recognizes only the existing exact Unit number constraint representations`, async () => {
    for (const meta of [
      { modelName: "Unit", target: ["organization_id", "number"] },
      driver({ name: "units_organization_id_number_key" }),
      driver({ fields: ["organization_id", "number"] }),
      driver({ fields: ["number", "organization_id"] }),
    ]) {
      const error = failure(meta);
      await assert.rejects(attempt(error, operation), (result) => result instanceof UnitNumberExistsError && result.cause === error);
    }
  });

  test(`unit ${operation} preserves unrelated, incomplete and malformed errors instead of softening them to a conflict`, async () => {
    const cases = [
      new Error("private ordinary error"),
      failure(driver({ fields: ["organization_id", "number"] }), "P2003"),
      failure({ ...driver({ fields: ["organization_id", "number"] }), modelName: "Membership" }),
      failure(driver({ fields: ["id"] })),
      failure(driver({ fields: ["organization_id"] })),
      failure(driver({ fields: ["number", "number"] })),
      failure(driver({ fields: ["organization_id", "number", "id"] })),
      failure(driver({ fields: "organization_id,number" })),
      failure(driver({ fields: ["organizationId", "number"] })),
      failure(driver({ name: "units_pkey" })),
      failure(driver({ fields: ["organization_id", "number"] }, "ForeignKeyConstraintViolation")),
      failure({ modelName: "Unit", driverAdapterError: null }),
      failure({ modelName: "Unit" }),
    ];
    for (const error of cases) await assert.rejects(attempt(error, operation), (result) => result === error);
  });
}

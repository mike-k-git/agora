import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../generated/prisma/client";

export interface DatabaseHealthClient {
  ping(): Promise<void>;
}

export interface DatabaseClient extends DatabaseHealthClient {
  readonly prisma: PrismaClient;
  disconnect(): Promise<void>;
}

export function createDatabaseClient(databaseUrl: string): DatabaseClient {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
  });
  const prisma = new PrismaClient({ adapter });

  return {
    prisma,
    async ping(): Promise<void> {
      // Prisma has no model-independent connectivity operation.
      await prisma.$queryRaw`SELECT 1`;
    },
    async disconnect(): Promise<void> {
      await prisma.$disconnect();
    },
  };
}

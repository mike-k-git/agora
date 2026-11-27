// Resets Core's database and writes the records one test starts from.
//
// Runs inside the fixtures container (tests/e2e/stack.sh), which is Core's
// tools image with this folder mounted at core/backend/e2e, so it uses Core's
// own code for what a record must look like: password hashes, invite token
// hashes, access tokens. It never calls Core's HTTP API, so a test does not
// depend on routes it does not test.
//
//   printf '%s' '<spec>' | docker exec -i agora-e2e-fixtures pnpm --silent exec tsx e2e/fixture.ts
//
// The spec (JSON on stdin) names records by a key the test chooses; the answer
// (JSON on stdout) gives each key its ids, tokens and claim tokens:
//   users:         { key: { email } }
//   organizations: { key: { name, address?, admins?: [userKey], units?: { number: { name? } } } }
//   memberships:   [ { user, organization, unit, type: OWNER | TENANT } ]
//   invites:       { key: { organization, unit, email, role: OWNER | TENANT } }
//   requests:      { key: { requester: userKey, name, address? } }
//   motions:       { key: { organization, admin: userKey, title, description?,
//                           quorum?, passing?, state, closesInSeconds? } }
//     state DRAFT or PUBLISHED: made through Core's motion services, window a
//     week ahead. state OPENING: inserted PUBLISHED with a 30-minute window
//     that ends closesInSeconds from now (default 60), the way `make seed`
//     makes its closed motions (closed-motions.ts), so Core's voting routine
//     opens it within seconds and closes it when the window ends.
// The dev superuser (superuser@agora.local) is always created again.
import { randomUUID } from "node:crypto";

import { createDatabaseClient } from "../src/database/prisma";
import { createAccessTokenService } from "../src/modules/auth/access-token";
import { createPasswordService } from "../src/modules/auth/password";
import { createSuperuserAccount } from "../src/modules/auth/superuser-account";
import { createInvitationTokenService } from "../src/modules/invitations/invitation-token";
import { INVITE_TTL_SECONDS } from "../src/modules/invitations/service";
import { createMotionServices } from "../src/modules/motions/setup";
import { insertPublished } from "../src/modules/seed/closed-motions";

// Every account the fixtures create signs in with this password.
const PASSWORD = "e2e-password-123";
const SUPERUSER_EMAIL = "superuser@agora.local";

type Role = "OWNER" | "TENANT";
type Ratio = `${number}.${number}`;
const DAY_MS = 24 * 60 * 60 * 1000;
// Core's own defaults (config/environment.ts); the fixtures container is not
// given CORE_LIFECYCLE_*.
const LIFECYCLE_TIMEOUTS = { lockTimeoutMs: 3_000, statementTimeoutMs: 4_000 };

interface Spec {
  users?: Record<string, { email: string }>;
  organizations?: Record<
    string,
    { name: string; address?: string; admins?: string[]; units?: Record<string, { name?: string }> }
  >;
  memberships?: { user: string; organization: string; unit: string; type: Role }[];
  invites?: Record<string, { organization: string; unit: string; email: string; role: Role }>;
  requests?: Record<string, { requester: string; name: string; address?: string }>;
  motions?: Record<
    string,
    {
      organization: string;
      admin: string;
      title: string;
      description?: string;
      quorum?: Ratio;
      passing?: Ratio;
      state: "DRAFT" | "PUBLISHED" | "OPENING";
      closesInSeconds?: number;
    }
  >;
}

function required(name: string): string {
  const value = process.env[name] ?? "";
  if (value === "") {
    throw new Error(`${name} is empty in the fixtures container; recreate it: sh tests/e2e/stack.sh down && sh tests/e2e/stack.sh up`);
  }
  return value;
}

function lookup<T>(map: Record<string, T>, key: string, what: string): T {
  const value = map[key];
  if (value === undefined) {
    throw new Error(`the spec names ${what} '${key}', which it does not define`);
  }
  return value;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const input = (await readStdin()).trim();
  const spec: Spec = input === "" ? {} : (JSON.parse(input) as Spec);
  const superuserId = required("SUPERUSER_BOOTSTRAP_ID");
  const superuserPassword = required("DEV_SUPERUSER_PASSWORD");
  const accessTokens = createAccessTokenService(
    Buffer.from(required("CORE_ACCESS_TOKEN_SECRET"), "base64"),
  );
  const runId = required("E2E_RUN_ID");
  const database = createDatabaseClient(required("DATABASE_URL"));
  const prisma = database.prisma;

  try {
    // Fails closed (#267, condition a): only a database that stack.sh marked
    // for this run is emptied; the dev database never carries the mark.
    const [mark] = await prisma.$queryRaw<{ comment: string | null }[]>`
      SELECT shobj_description(oid, 'pg_database') AS comment
      FROM pg_database WHERE datname = current_database()`;
    if (mark?.comment !== `agora-e2e:${runId}`) {
      throw new Error(
        "refusing to reset: this database is not the one tests/e2e/stack.sh up created for this run",
      );
    }

    // Every table but Prisma's migration history: the next test starts empty.
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    if (tables.length > 0) {
      const list = tables.map(({ tablename }) => `"public"."${tablename}"`).join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
    }

    const passwords = await createPasswordService();
    await createSuperuserAccount(prisma, passwords, {
      id: superuserId,
      email: SUPERUSER_EMAIL,
      password: superuserPassword,
    });

    const now = new Date();
    const passwordHash = await passwords.hash(PASSWORD);
    const out = {
      superuser: {
        id: superuserId,
        email: SUPERUSER_EMAIL,
        password: superuserPassword,
        token: await accessTokens.issue(superuserId),
      },
      users: {} as Record<string, { id: string; email: string; password: string; token: string }>,
      organizations: {} as Record<string, { id: string; units: Record<string, string> }>,
      invites: {} as Record<string, { id: string; claimToken: string }>,
      requests: {} as Record<string, { id: string }>,
      motions: {} as Record<string, { id: string; closesAt: string }>,
    };

    for (const [key, user] of Object.entries(spec.users ?? {})) {
      const id = randomUUID();
      const email = user.email.trim().toLowerCase();
      await prisma.user.create({ data: { id, email, passwordHash, createdAt: now, updatedAt: now } });
      out.users[key] = { id, email, password: PASSWORD, token: await accessTokens.issue(id) };
    }

    for (const [key, organization] of Object.entries(spec.organizations ?? {})) {
      const id = randomUUID();
      await prisma.organization.create({
        data: { id, name: organization.name, address: organization.address ?? null, createdAt: now, updatedAt: now },
      });
      for (const admin of organization.admins ?? []) {
        await prisma.organizationAdmin.create({
          data: { id: randomUUID(), userId: lookup(out.users, admin, "user").id, organizationId: id, createdAt: now },
        });
      }
      const units: Record<string, string> = {};
      for (const [number, unit] of Object.entries(organization.units ?? {})) {
        units[number] = randomUUID();
        await prisma.unit.create({
          data: { id: units[number], organizationId: id, number, name: unit.name ?? null, createdAt: now, updatedAt: now },
        });
      }
      out.organizations[key] = { id, units };
    }

    for (const membership of spec.memberships ?? []) {
      const organization = lookup(out.organizations, membership.organization, "organization");
      await prisma.membership.create({
        data: {
          id: randomUUID(),
          userId: lookup(out.users, membership.user, "user").id,
          organizationId: organization.id,
          unitId: lookup(organization.units, membership.unit, "unit"),
          type: membership.type,
          validFrom: now,
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    const inviteTokens = createInvitationTokenService();
    for (const [key, invite] of Object.entries(spec.invites ?? {})) {
      const organization = lookup(out.organizations, invite.organization, "organization");
      const token = inviteTokens.generate();
      const id = randomUUID();
      await prisma.invite.create({
        data: {
          id,
          email: invite.email.trim().toLowerCase(),
          organizationId: organization.id,
          unitId: lookup(organization.units, invite.unit, "unit"),
          role: invite.role,
          tokenHash: token.tokenHash,
          expiresAt: new Date(now.getTime() + INVITE_TTL_SECONDS * 1_000),
          createdAt: now,
          updatedAt: now,
        },
      });
      out.invites[key] = { id, claimToken: token.token };
    }

    for (const [key, request] of Object.entries(spec.requests ?? {})) {
      const id = randomUUID();
      await prisma.organizationRequest.create({
        data: {
          id,
          requesterUserId: lookup(out.users, request.requester, "user").id,
          organizationName: request.name,
          address: request.address ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
      out.requests[key] = { id };
    }

    const { motionCatalog, motionPublication } = createMotionServices(prisma, LIFECYCLE_TIMEOUTS);
    for (const [key, motion] of Object.entries(spec.motions ?? {})) {
      const organizationId = lookup(out.organizations, motion.organization, "organization").id;
      const adminId = lookup(out.users, motion.admin, "user").id;
      const fields = {
        title: motion.title,
        description: motion.description ?? `${motion.title} (e2e)`,
        quorum: motion.quorum ?? "0.5000",
        passing: motion.passing ?? "0.5000",
      };
      if (motion.state === "OPENING") {
        const seconds = motion.closesInSeconds ?? 60;
        const id = await insertPublished(prisma, organizationId, adminId, fields, seconds * 1_000);
        out.motions[key] = { id, closesAt: new Date(Date.now() + seconds * 1_000).toISOString() };
        continue;
      }
      const start = Date.now();
      const created = await motionCatalog.createDraft(adminId, {
        organizationId,
        title: fields.title,
        description: fields.description,
        voteType: "OWNER_VOTING",
        quorumThreshold: fields.quorum,
        passingThreshold: fields.passing,
        opensAt: new Date(start + 7 * DAY_MS),
        closesAt: new Date(start + 14 * DAY_MS),
      });
      if (motion.state === "PUBLISHED") {
        await motionPublication.publish(adminId, created.id);
      }
      out.motions[key] = { id: created.id, closesAt: new Date(start + 14 * DAY_MS).toISOString() };
    }

    process.stdout.write(`${JSON.stringify(out)}\n`);
  } finally {
    await database.disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`fixture: ${message}\n`);
  process.exitCode = 1;
});

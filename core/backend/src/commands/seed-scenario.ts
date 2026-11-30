import { getEnvironment } from "../config/environment";
import { createDatabaseClient } from "../database/prisma";
import { createAccessTokenService } from "../modules/auth/access-token";
import { createPasswordService } from "../modules/auth/password";
import { createRefreshCredentialService } from "../modules/auth/refresh-credential";
import { createAuthRepository } from "../modules/auth/repository";
import { createAuthService } from "../modules/auth/service";
import { createMembershipsRepository } from "../modules/memberships/repository";
import { createMembershipsService } from "../modules/memberships/service";
import { createOrganizationRequestsRepository } from "../modules/organization-requests/repository";
import { createOrganizationRequestsService } from "../modules/organization-requests/service";
import { createOrganizationsRepository } from "../modules/organizations/repository";
import { createOrganizationsService } from "../modules/organizations/service";
import { createMotionServices } from "../modules/motions/setup";
import { checkScenario } from "../modules/seed/check";
import { applyClosedMotions } from "../modules/seed/closed-motions";
import { SCENARIO, SEED_PASSWORD, applyScenario, scenarioEmails } from "../modules/seed/scenario";

// Run inside the running core-backend container by infra/seed/seed.sh
// (`make seed`, `make seed-evaluation`): it uses that container's environment,
// and checks the result against the backend serving in it.

async function main(): Promise<number> {
  const environment = getEnvironment();
  const baseUrl = `http://127.0.0.1:${environment.PORT}`;
  const log = (line: string) => process.stdout.write(`seed: ${line}\n`);
  const database = createDatabaseClient(environment.DATABASE_URL);
  try {
    const passwords = await createPasswordService();
    const lifecycleTimeouts = {
      lockTimeoutMs: environment.CORE_LIFECYCLE_LOCK_TIMEOUT_MS,
      statementTimeoutMs: environment.CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS,
    };
    const organizationsRepository = createOrganizationsRepository(
      database.prisma,
      undefined,
      lifecycleTimeouts,
    );
    await applyScenario({
      prisma: database.prisma,
      auth: createAuthService({
        repository: createAuthRepository(database.prisma, undefined, { ...lifecycleTimeouts }),
        passwords,
        accessTokens: createAccessTokenService(environment.CORE_ACCESS_TOKEN_SECRET),
        refreshCredentials: createRefreshCredentialService(),
      }),
      organizations: createOrganizationsService({ repository: organizationsRepository }),
      organizationRequests: createOrganizationRequestsService({
        repository: createOrganizationRequestsRepository(database.prisma, lifecycleTimeouts),
        superUserIds: new Set(environment.SUPERUSER_USER_IDS),
      }),
      memberships: createMembershipsService({
        repository: createMembershipsRepository(database.prisma, lifecycleTimeouts),
        organizations: organizationsRepository,
      }),
      ...createMotionServices(database.prisma, lifecycleTimeouts),
      superUserIds: environment.SUPERUSER_USER_IDS,
      log,
    });
    // Closed motions need Core's voting routine and an insert that bypasses
    // Core's services (closed-motions.ts). Core's database role may make that
    // insert in prod too, so this NODE_ENV check is what keeps it out of prod.
    if (environment.NODE_ENV !== "development") {
      log("no closed motions: they are seeded in dev only");
    } else if (environment.CORE_VOTING_ENABLED !== true) {
      log("no closed motions: voting is off in this core-backend (CORE_VOTING_ENABLED)");
    } else if (!environment.CORE_VOTING_RPC_URL || !environment.CORE_VOTING_PROFILE_JSON) {
      throw new Error("voting is on but CORE_VOTING_RPC_URL or CORE_VOTING_PROFILE_JSON is empty in this core-backend");
    } else {
      await applyClosedMotions(SCENARIO, {
        prisma: database.prisma,
        baseUrl,
        rpcUrl: environment.CORE_VOTING_RPC_URL,
        profileJson: environment.CORE_VOTING_PROFILE_JSON,
        log,
      });
    }
  } finally {
    await database.disconnect();
  }

  const problems = await checkScenario(baseUrl, SCENARIO);
  if (problems.length > 0) {
    for (const problem of problems) {
      process.stderr.write(`seed: check failed: ${problem}\n`);
    }
    return 1;
  }
  const emails = [...new Set(scenarioEmails(SCENARIO))];
  process.stdout.write(
    `seed: checked, ${emails.length} accounts sign in with password ${SEED_PASSWORD}:\n${emails
      .map((email) => `  ${email}\n`)
      .join("")}`,
  );
  return 0;
}

void main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`seed: ${message}\n`);
    process.exitCode = 1;
  });

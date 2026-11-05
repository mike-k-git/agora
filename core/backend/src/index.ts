import { buildApp } from "./app";
import { getEnvironment } from "./config/environment";
import { getSafeErrorMetadata } from "./middleware/log-safety";
import { createDatabaseClient } from "./database/prisma";
import { createRefreshCleanupService } from "./modules/auth/cleanup";
import { createErasureDeliveryService } from "./modules/auth/erasure-delivery";
import { createAccountErasureDeliveryRepository } from "./modules/auth/erasure-delivery-repository";
import { createAccessTokenService } from "./modules/auth/access-token";
import { createPasswordService } from "./modules/auth/password";
import { createRefreshCredentialService } from "./modules/auth/refresh-credential";
import { createAuthRepository } from "./modules/auth/repository";
import { createAuthService } from "./modules/auth/service";
import { createAccountErasureNotices } from "./modules/auth/account-erasure-notice";
import { createMailServiceFromEnvironment } from "./modules/mail/setup";
import { createInvitationTokenService } from "./modules/invitations/invitation-token";
import { createInvitationsRepository } from "./modules/invitations/repository";
import { createInvitationsService } from "./modules/invitations/service";
import { createMembershipsRepository } from "./modules/memberships/repository";
import { createMembershipsService } from "./modules/memberships/service";
import { createOrganizationRequestsRepository } from "./modules/organization-requests/repository";
import { createOrganizationRequestsService } from "./modules/organization-requests/service";
import { createOrganizationsRepository } from "./modules/organizations/repository";
import { createOrganizationsService } from "./modules/organizations/service";
import { createMotionServices } from "./modules/motions/setup";
import { createVmsErasureClient } from "./modules/auth/vms-erasure-client";

async function start(): Promise<void> {
  const environment = getEnvironment();
  const database = createDatabaseClient(environment.DATABASE_URL);
  const passwords = await createPasswordService();
  const accessTokens = createAccessTokenService(
    environment.CORE_ACCESS_TOKEN_SECRET,
  );
  const lifecycleTimeouts = {
    lockTimeoutMs: environment.CORE_LIFECYCLE_LOCK_TIMEOUT_MS,
    statementTimeoutMs: environment.CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS,
  };
  const repository = createAuthRepository(database.prisma, undefined, {
    ...lifecycleTimeouts,
  });
  const auth = createAuthService({
    repository,
    passwords,
    accessTokens,
    refreshCredentials: createRefreshCredentialService(),
    // The delegate is invoked only by requests after mail/notices are initialized
    // below and before app.listen; the app logger is shared with #273's service.
    erasureNotices: { prepare: (recipient) => accountErasureNotices.prepare(recipient) },
  });
  const organizationsRepository = createOrganizationsRepository(
    database.prisma,
    undefined,
    lifecycleTimeouts,
  );
  const organizations = createOrganizationsService({
    repository: organizationsRepository,
  });
  const invitations = createInvitationsService({
    repository: createInvitationsRepository(database.prisma, lifecycleTimeouts),
    organizations: organizationsRepository,
    tokens: createInvitationTokenService(),
  });
  const memberships = createMembershipsService({
    repository: createMembershipsRepository(database.prisma, lifecycleTimeouts),
    organizations: organizationsRepository,
  });
  const organizationRequests = createOrganizationRequestsService({
    repository: createOrganizationRequestsRepository(
      database.prisma,
      lifecycleTimeouts,
    ),
    superUserIds: new Set(environment.SUPERUSER_USER_IDS),
  });
  const app = buildApp({
    auth,
    organizations,
    invitations,
    memberships,
    organizationRequests,
    ...createMotionServices(database.prisma, lifecycleTimeouts),
    database,
    documentationEnabled: environment.API_DOCUMENTATION_ENABLED,
  });
  // The account-mail service (#183). Erasure sends only a post-commit notice;
  // confirmation/reset/invite/export integrations remain separate work.
  const mail = createMailServiceFromEnvironment(environment, app.log);
  const accountErasureNotices = createAccountErasureNotices({ mail, logger: app.log });
  app.log.info(
    { smtpHost: environment.SMTP_HOST, smtpPort: environment.SMTP_PORT },
    "Mail service configured",
  );
  const refreshCleanup = createRefreshCleanupService({
    repository,
    intervalSeconds: environment.REFRESH_CLEANUP_INTERVAL_SECONDS,
    batchSize: environment.REFRESH_CLEANUP_BATCH_SIZE,
    enabled: environment.REFRESH_CLEANUP_ENABLED,
    logger: app.log,
  });
  const erasureDelivery =
    environment.ERASURE_DELIVERY_ENABLED &&
    environment.VMS_URL !== undefined &&
    environment.VMS_ERASURE_PRIVATE_KEY_BASE64 !== undefined
      ? createErasureDeliveryService({
          repository: createAccountErasureDeliveryRepository(database.prisma),
          client: createVmsErasureClient({
            baseUrl: environment.VMS_URL,
            privateKeyBase64: environment.VMS_ERASURE_PRIVATE_KEY_BASE64,
            issuer: "core",
            requestTimeoutMs: environment.ERASURE_DELIVERY_REQUEST_TIMEOUT_MS,
          }),
          logger: app.log,
          intervalSeconds: environment.ERASURE_DELIVERY_INTERVAL_SECONDS,
          batchSize: environment.ERASURE_DELIVERY_BATCH_SIZE,
          leaseSeconds: environment.ERASURE_DELIVERY_LEASE_SECONDS,
          maxBackoffSeconds: environment.ERASURE_DELIVERY_MAX_BACKOFF_SECONDS,
          enabled: true,
        })
      : undefined;
  let shutdownStarted = false;

  async function shutdown(signal: NodeJS.Signals): Promise<void> {
    if (shutdownStarted) {
      return;
    }

    shutdownStarted = true;
    app.log.info({ signal }, "Shutting down Core backend");

    try {
      await refreshCleanup.stop();
    } catch (error) {
      app.log.error(getSafeErrorMetadata(error), "Refresh cleanup shutdown failed");
      process.exitCode = 1;
    }

    try {
      await erasureDelivery?.stop();
    } catch (error) {
      app.log.error(getSafeErrorMetadata(error), "Account erasure delivery shutdown failed");
      process.exitCode = 1;
    }

    try {
      await app.close();
    } catch (error) {
      app.log.error(getSafeErrorMetadata(error), "HTTP server shutdown failed");
      process.exitCode = 1;
    }

    try {
      await database.disconnect();
    } catch (error) {
      app.log.error(getSafeErrorMetadata(error), "Database shutdown failed");
      process.exitCode = 1;
    }
  }

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await app.listen({ host: "0.0.0.0", port: environment.PORT });
    refreshCleanup.start();
    erasureDelivery?.start();
  } catch (error) {
    app.log.error(getSafeErrorMetadata(error), "Core backend startup failed");
    await database.disconnect();
    process.exitCode = 1;
  }
}

void start().catch((error: unknown) => {
  console.error("Core backend initialization failed", getSafeErrorMetadata(error));
  process.exitCode = 1;
});

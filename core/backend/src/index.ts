import { createApplicationLifecycle } from "./application-lifecycle";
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
import { accountExportRoutes } from "./modules/auth/account-export";
import { createExportUnitBallotsClient } from "./modules/auth/export-unit-ballots";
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
import { createVotingApplication } from "./modules/motions/voting-application";
import { createMotionServices } from "./modules/motions/setup";
import { createPublicationNotices } from "./modules/notifications/publication-notices";
import { publicationNoticeRoutes } from "./modules/notifications/routes";
import { createVmsErasureClient } from "./modules/auth/vms-erasure-client";

async function start(): Promise<void> {
  const environment = getEnvironment();
  const database = createDatabaseClient(environment.DATABASE_URL);
  let constructedApp: ReturnType<typeof buildApp> | undefined;
  let lifecycle: ReturnType<typeof createApplicationLifecycle> | undefined;
  try {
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
    constructedApp = app;
    app.register(publicationNoticeRoutes, {
      auth,
      notices: createPublicationNotices(database.prisma, lifecycleTimeouts),
    });
    const voting = createVotingApplication(app, auth, database.prisma, {
      enabled: environment.CORE_VOTING_ENABLED,
      profileJson: environment.CORE_VOTING_PROFILE_JSON, rpcUrl: environment.CORE_VOTING_RPC_URL,
      vmsUrl: environment.VMS_URL, serviceKeyBase64: environment.VMS_SERVICE_PRIVATE_KEY_BASE64,
      userKeyBase64: environment.VMS_USER_PRIVATE_KEY_BASE64, lifecycleTimeouts,
    });
    const mail = createMailServiceFromEnvironment(environment, app.log);
    const accountErasureNotices = createAccountErasureNotices({ mail, logger: app.log });
    let readUnitBallots: ReturnType<typeof createExportUnitBallotsClient> | undefined;
    if (environment.VMS_URL && environment.VMS_SERVICE_PRIVATE_KEY_BASE64) {
      try {
        readUnitBallots = createExportUnitBallotsClient({
          baseUrl: environment.VMS_URL,
          privateKeyBase64: environment.VMS_SERVICE_PRIVATE_KEY_BASE64,
          requestTimeoutMs: 10_000,
        });
      } catch {
        app.log.error("Account export VMS configuration is invalid");
      }
    }
    app.register(accountExportRoutes, {
      auth, prisma: database.prisma, readUnitBallots, mail, lifecycleTimeouts,
    });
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
    lifecycle = createApplicationLifecycle({
      http: {
        listen: () => app.listen({ host: "0.0.0.0", port: environment.PORT }),
        close: () => app.close(),
      },
      database,
      owners: [refreshCleanup, ...(erasureDelivery ? [erasureDelivery] : []), ...(voting ? [voting] : [])],
      logger: app.log,
    });
    const application = lifecycle;
    let shutdownReported = false;
    async function shutdown(signal: NodeJS.Signals): Promise<void> {
      if (!shutdownReported) {
        shutdownReported = true;
        app.log.info({ signal }, "Shutting down Core backend");
      }
      if (await application.shutdown() !== "closed") process.exitCode = 1;
    }

    process.on("SIGINT", () => {
      void shutdown("SIGINT");
    });
    process.on("SIGTERM", () => {
      void shutdown("SIGTERM");
    });

    await application.start();
  } catch (error) {
    // Before the lifecycle acquires the app, construction can still fail (keys,
    // password/mail setup). No background owner has started at that point.
    if (lifecycle) await lifecycle.shutdown();
    else {
      try { await constructedApp?.close(); }
      finally { await database.disconnect(); }
    }
    throw error;
  }
}

void start().catch((error: unknown) => {
  console.error("Core backend initialization failed", getSafeErrorMetadata(error));
  process.exitCode = 1;
});

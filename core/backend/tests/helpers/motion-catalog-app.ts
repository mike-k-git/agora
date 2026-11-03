import { buildApp, type BuildAppOptions } from "../../src/app";
import type { DatabaseHealthClient } from "../../src/database/prisma";
import type { AuthService } from "../../src/modules/auth/service";
import type { MotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { motionCatalogRoutes } from "../../src/modules/motions/catalog-routes";
import { createMotionCatalogService } from "../../src/modules/motions/catalog-service";

function unused<T extends object>(): T {
  return new Proxy({}, { get() { return () => { throw new Error("Unexpected unrelated service in motion catalog acceptance"); }; } }) as T;
}

export function buildMotionCatalogTestApp(
  auth: AuthService,
  repository: MotionCatalogRepository,
  options: { registered?: boolean; documentationEnabled?: boolean; database?: DatabaseHealthClient; logger?: BuildAppOptions["logger"] } = {},
) {
  const app = buildApp({
    auth, database: options.database ?? { async ping() {} },
    organizations: unused<BuildAppOptions["organizations"]>(),
    invitations: unused<BuildAppOptions["invitations"]>(),
    memberships: unused<BuildAppOptions["memberships"]>(),
    organizationRequests: unused<BuildAppOptions["organizationRequests"]>(),
    documentationEnabled: options.documentationEnabled ?? false, logger: options.logger ?? false,
  });
  if (options.registered ?? true) {
    app.register(motionCatalogRoutes, { auth, motions: createMotionCatalogService({ repository }) });
  }
  return app;
}

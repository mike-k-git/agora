import type { PrismaClient } from "../../generated/prisma/client";
import type { UserLifecycleTimeouts } from "../auth/user-lifecycle";
import { createMotionCatalogRepository } from "./catalog-repository";
import { createMotionCatalogService } from "./catalog-service";
import { createMotionPublicationRepository } from "./publication-repository";
import { createMotionPublicationService } from "./publication-service";

/** App-owned metadata/publication services over the borrowed Core pool.
 * Construction starts no worker, signer, timer or VMS request.
 */
export function createMotionServices(prisma: PrismaClient, lifecycleTimeouts: UserLifecycleTimeouts) {
  return {
    motionCatalog: createMotionCatalogService({
      repository: createMotionCatalogRepository(prisma, { lifecycleTimeouts }),
    }),
    motionPublication: createMotionPublicationService(
      createMotionPublicationRepository(prisma, { lifecycleTimeouts }),
    ),
  };
}

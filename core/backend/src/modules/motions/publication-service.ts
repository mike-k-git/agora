import { ApplicationError } from "../../errors/application-error";
import type { MotionCatalogRecord } from "./catalog-repository";
import { MotionPublicationConflictError, type MotionPublicationRepository } from "./publication-repository";

export interface MotionPublicationService {
  publish(userId: string, motionId: string): Promise<MotionCatalogRecord>;
}

export function createMotionPublicationService(repository: MotionPublicationRepository): MotionPublicationService {
  return {
    async publish(userId, motionId) {
      try {
        const result = await repository.publish(userId, motionId);
        if (result === null) throw new ApplicationError({ statusCode: 404, detail: "The motion was not found." });
        return result;
      } catch (error) {
        if (error instanceof MotionPublicationConflictError) {
          throw new ApplicationError({ statusCode: 409, detail: "The motion cannot be published in its current state." });
        }
        throw error;
      }
    },
  };
}

import { ApplicationError } from "../../errors/application-error";
import type { MotionStatus } from "../../generated/prisma/client";
import type { MotionCatalogRecord, MotionCatalogRepository } from "./catalog-repository";
import { InvalidMotionDraftError, type DraftMotionInput } from "./draft-input";

export type MotionCatalogScope = "drafts" | "active" | "past";
const scopes: Record<MotionCatalogScope, readonly MotionStatus[]> = {
  drafts: ["DRAFT", "IN_PROGRESS"],
  active: ["PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED"],
  past: ["CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN"],
};

export interface MotionCatalogService {
  createDraft(userId: string, input: DraftMotionInput): Promise<MotionCatalogRecord>;
  list(userId: string, organizationId: string, scope: MotionCatalogScope, limit: number): Promise<MotionCatalogRecord[]>;
  get(userId: string, motionId: string): Promise<MotionCatalogRecord>;
}

function organizationNotFound(): ApplicationError {
  return new ApplicationError({ detail: "The organization was not found.", statusCode: 404 });
}

export function createMotionCatalogService({ repository }: { repository: MotionCatalogRepository }): MotionCatalogService {
  return {
    async createDraft(userId, input) {
      try {
        const created = await repository.createDraft(userId, input);
        if (created === null) throw organizationNotFound();
        return created;
      } catch (error) {
        if (error instanceof InvalidMotionDraftError) {
          throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
        }
        throw error;
      }
    },
    async list(userId, organizationId, scope, limit) {
      const motions = await repository.listVisible(userId, organizationId, { statuses: scopes[scope], limit });
      if (motions === null) throw organizationNotFound();
      return motions;
    },
    async get(userId, motionId) {
      const motion = await repository.findVisible(userId, motionId);
      if (motion === null) {
        throw new ApplicationError({ detail: "The motion was not found.", statusCode: 404 });
      }
      return motion;
    },
  };
}

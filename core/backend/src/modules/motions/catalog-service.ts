import { ApplicationError } from "../../errors/application-error";
import type { MotionStatus } from "../../generated/prisma/client";
import { MotionDraftConflictError, type MotionCatalogRecord, type MotionCatalogRepository } from "./catalog-repository";
import { InvalidMotionDraftError, type DraftMotionInput, type DraftMotionPatch } from "./draft-input";
import { decodeMotionCursor, encodeMotionCursor, InvalidMotionCursorError } from "./catalog-cursor";

export type MotionCatalogScope = "drafts" | "active" | "past";
const scopes: Record<MotionCatalogScope, readonly MotionStatus[]> = {
  drafts: ["DRAFT", "IN_PROGRESS"],
  active: ["PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED"],
  past: ["CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN"],
};

export interface MotionCatalogService {
  createDraft(userId: string, input: DraftMotionInput): Promise<MotionCatalogRecord>;
  updateDraft(userId: string, motionId: string, input: DraftMotionPatch): Promise<MotionCatalogRecord>;
  list(userId: string, organizationId: string, scope: MotionCatalogScope, limit: number, cursor?: string): Promise<{ items: MotionCatalogRecord[]; nextCursor: string | null }>;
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
    async updateDraft(userId, motionId, input) {
      try {
        const updated = await repository.updateDraft(userId, motionId, input);
        if (updated === null) throw new ApplicationError({ detail: "The motion was not found.", statusCode: 404 });
        return updated;
      } catch (error) {
        if (error instanceof InvalidMotionDraftError) throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
        if (error instanceof MotionDraftConflictError) throw new ApplicationError({ detail: "The motion cannot be edited as an ordinary draft.", statusCode: 409 });
        throw error;
      }
    },
    async list(userId, organizationId, scope, limit, cursor) {
      const context = { actor: userId, organization: organizationId, scope };
      let afterId: string | undefined;
      try { afterId = cursor === undefined ? undefined : decodeMotionCursor(cursor, context); }
      catch (error) {
        if (error instanceof InvalidMotionCursorError) throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
        throw error;
      }
      const motions = await repository.listVisible(userId, organizationId, { statuses: scopes[scope], limit, afterId, includeNext: true });
      if (motions === null) throw organizationNotFound();
      const items = motions.slice(0, limit);
      return { items, nextCursor: motions.length > limit ? encodeMotionCursor({ ...context, after: items.at(-1)!.id }) : null };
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

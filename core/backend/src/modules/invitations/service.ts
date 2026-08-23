import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import { requireOrganizationAdmin } from "../organizations/service";
import type { OrganizationsRepository } from "../organizations/repository";
import type { InvitationTokenService } from "./invitation-token";
import {
  PendingInviteExistsError,
  type InvitationsRepository,
  type InviteRecord,
  type MembershipRecord,
  type MembershipTypeValue,
} from "./repository";

export const INVITE_TTL_SECONDS = 604_800;

export interface CreatedInvite extends InviteRecord {
  claimToken: string;
}

export interface CreateInviteInput {
  email: string;
  unitId: string;
  role: MembershipTypeValue;
}

export interface InvitationsService {
  createInvite(
    userId: string,
    organizationId: string,
    input: CreateInviteInput,
  ): Promise<CreatedInvite>;
  listInvites(userId: string, organizationId: string): Promise<InviteRecord[]>;
  revokeInvite(userId: string, inviteId: string): Promise<void>;
  claimInvite(userId: string, token: string): Promise<MembershipRecord>;
  listMemberships(
    userId: string,
    organizationId: string,
  ): Promise<MembershipRecord[]>;
}

interface InvitationsServiceDependencies {
  repository: InvitationsRepository;
  organizations: OrganizationsRepository;
  tokens: InvitationTokenService;
  createId?: () => string;
  now?: () => Date;
}

function canonicalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function organizationNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The organization was not found.",
    statusCode: 404,
  });
}

function unitNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The unit was not found.",
    statusCode: 404,
  });
}

function inviteNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The invite was not found.",
    statusCode: 404,
  });
}

function pendingInviteExists(cause?: unknown): ApplicationError {
  return new ApplicationError({
    detail: "A pending invite already exists for this email in the organization.",
    statusCode: 409,
    cause,
  });
}

function invalidClaimToken(): ApplicationError {
  return new ApplicationError({
    detail: "The claim token is invalid.",
    statusCode: 400,
  });
}

function inviteNotClaimable(): ApplicationError {
  return new ApplicationError({
    detail: "The invite is no longer claimable.",
    statusCode: 409,
  });
}

function claimedInviteNotRevocable(): ApplicationError {
  return new ApplicationError({
    detail: "A claimed invite cannot be revoked.",
    statusCode: 409,
  });
}

function activeMembershipExists(): ApplicationError {
  return new ApplicationError({
    detail: "You already hold an active membership for this unit.",
    statusCode: 409,
  });
}

export function createInvitationsService({
  repository,
  organizations,
  tokens,
  createId = randomUUID,
  now = () => new Date(),
}: InvitationsServiceDependencies): InvitationsService {
  return {
    async createInvite(userId, organizationId, input) {
      await requireOrganizationAdmin(organizations, userId, organizationId);

      const unit = await organizations.findUnit(input.unitId);

      if (unit === null || unit.organizationId !== organizationId) {
        throw unitNotFound();
      }

      const token = tokens.generate();
      const createdAt = now();

      try {
        const invite = await repository.createInvite({
          actorUserId: userId,
          id: createId(),
          email: canonicalizeEmail(input.email),
          organizationId,
          unitId: input.unitId,
          role: input.role,
          tokenHash: token.tokenHash,
          expiresAt: new Date(createdAt.getTime() + INVITE_TTL_SECONDS * 1_000),
          createdAt,
          updatedAt: createdAt,
        });

        return { ...invite, claimToken: token.token };
      } catch (error) {
        if (error instanceof PendingInviteExistsError) {
          throw pendingInviteExists(error);
        }

        throw error;
      }
    },
    async listInvites(userId, organizationId) {
      await requireOrganizationAdmin(organizations, userId, organizationId);
      return repository.listInvites(organizationId);
    },
    async revokeInvite(userId, inviteId) {
      const invite = await repository.findInviteById(inviteId);

      if (invite === null) {
        throw inviteNotFound();
      }

      await requireOrganizationAdmin(organizations, userId, invite.organizationId);

      const result = await repository.revokeInvite(inviteId, now(), userId);

      if (result === "not-found") {
        throw inviteNotFound();
      }

      if (result === "claimed") {
        throw claimedInviteNotRevocable();
      }
    },
    async claimInvite(userId, token) {
      const tokenHash = tokens.hash(token);

      if (tokenHash === null) {
        throw invalidClaimToken();
      }

      const result = await repository.claimInvite({
        tokenHash,
        userId,
        membershipId: createId(),
        now: now(),
      });

      if (result.kind === "invalid") {
        throw invalidClaimToken();
      }

      if (result.kind === "unclaimable") {
        throw inviteNotClaimable();
      }

      if (result.kind === "already-member") {
        throw activeMembershipExists();
      }

      return result.membership;
    },
    async listMemberships(userId, organizationId) {
      await requireOrganizationAdmin(organizations, userId, organizationId);
      return repository.listMemberships(organizationId);
    },
  };
}

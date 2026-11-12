import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { ApplicationError } from "../../errors/application-error";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import type { MailService } from "../mail/contract";
import { createAuthenticate, setInvalidTokenChallenge } from "./authenticate";
import type { createExportUnitBallotsClient } from "./export-unit-ballots";
import type { AuthService } from "./service";
import {
  configureUserLifecycleTransaction,
  InactiveUserError,
  isActiveLifecycleUser,
  throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
  withUserLifecycleLocks,
  type UserLifecycleTimeouts,
} from "./user-lifecycle";

const accountExportSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  oauthProvider: true,
  oauthSubject: true,
  createdAt: true,
  updatedAt: true,
  memberships: {
    orderBy: { id: "asc" },
    select: {
      id: true, organizationId: true, unitId: true, type: true,
      validFrom: true, validTo: true, createdAt: true, updatedAt: true,
      notifications: {
        orderBy: { id: "asc" },
        select: {
          id: true, type: true, title: true, message: true, readAt: true,
          createdAt: true, publicationMotionId: true,
        },
      },
    },
  },
  organizationAdmins: {
    orderBy: { id: "asc" },
    select: { id: true, organizationId: true, createdAt: true },
  },
  organizationRequests: {
    orderBy: { id: "asc" },
    select: {
      id: true, organizationName: true, address: true, status: true,
      createdAt: true, updatedAt: true, reviewedAt: true,
    },
  },
  claimedInvites: {
    orderBy: { id: "asc" },
    select: {
      id: true, email: true, organizationId: true, unitId: true, role: true,
      status: true, createdAt: true, expiresAt: true, claimedAt: true, revokedAt: true,
    },
  },
  createdMotions: {
    orderBy: { id: "asc" },
    select: {
      id: true, organizationId: true, title: true, description: true, status: true,
      voteType: true, opensAt: true, closesAt: true, createdAt: true, updatedAt: true,
      clauseId: true, cancelledAt: true,
    },
  },
  motionStatusTransitions: {
    orderBy: { id: "asc" },
    select: {
      id: true, motionId: true, previousStatus: true, newStatus: true, changedAt: true,
    },
  },
  rosterAuthorizations: {
    select: {
      rosterUnit: {
        select: {
          motionId: true,
          snapshot: { select: { motion: { select: { status: true } } } },
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

interface AccountExportOptions {
  auth: AuthService;
  prisma: PrismaClient;
  readUnitBallots?: ReturnType<typeof createExportUnitBallotsClient>;
  mail: MailService;
  lifecycleTimeouts: UserLifecycleTimeouts;
}

const errorSchema = z.strictObject({ detail: z.string() });
const noInput = z.strictObject({});

export const accountExportRoutes: FastifyPluginAsyncZod<AccountExportOptions> = async (
  app,
  { auth, prisma, readUnitBallots, mail, lifecycleTimeouts },
) => {
  app.post("/auth/account-export", {
    onRequest: async (_request, reply) => {
      reply.header("Cache-Control", "private, no-store");
    },
    preHandler: createAuthenticate(auth),
    schema: {
      operationId: "exportCoreAccount",
      summary: "Download the authenticated user's data",
      tags: ["Authentication"],
      security: [{ CoreAccessToken: [] }],
      querystring: noInput,
      body: noInput.nullish(),
      response: {
        200: z.json().describe("Account export JSON attachment"),
        400: errorSchema,
        401: errorSchema,
        503: errorSchema,
      },
    },
  }, async (request, reply) => {
    const authentication = request.authentication;
    if (!authentication) throw new InactiveUserError();
    const { userId } = authentication;

    try {
      const snapshot = await prisma.$transaction(async (transaction) => {
        await configureUserLifecycleTransaction(transaction, lifecycleTimeouts);
        return transaction.user.findUnique({
          where: { id: userId, anonymizedAt: null },
          select: accountExportSelect,
        });
      }, {
        ...USER_LIFECYCLE_TRANSACTION_OPTIONS,
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
      if (!snapshot) throw new InactiveUserError();

      const ballots = await readUnitBallots?.(authentication);
      if (ballots?.kind !== "success") {
        throw new ApplicationError({
          statusCode: 503,
          detail: "The account export is temporarily unavailable. Please retry.",
        });
      }

      const exportedAt = new Date();
      const {
        memberships, organizationAdmins, organizationRequests, claimedInvites,
        createdMotions, motionStatusTransitions, rosterAuthorizations, ...profile
      } = snapshot;
      const coreMotionStatuses = new Map(rosterAuthorizations.map(({ rosterUnit }) =>
        [rosterUnit.motionId, rosterUnit.snapshot.motion.status] as const));
      const ballotMotionIds = new Set(ballots.data.unit_ballots.map((row) => row.motion_id));
      const file = JSON.stringify({
        schema_version: 1,
        exported_at: exportedAt.toISOString(),
        profile,
        memberships,
        organization_history: { admin_assignments: organizationAdmins, requests: organizationRequests },
        claimed_invitations: claimedInvites,
        authored_motions: createdMotions,
        motion_status_transitions: motionStatusTransitions.map(({ id, ...transition }) => ({
          id: id.toString(),
          ...transition,
        })),
        unit_ballots_note: "These are your units' latest ballots on motions where you were eligible to vote. A co-owner may have cast them.",
        unit_ballots: ballots.data.unit_ballots,
        unit_ballot_motion_statuses: [...ballotMotionIds].sort().map((motionId) => ({
          motion_id: motionId,
          core_status: coreMotionStatuses.get(motionId) ?? null,
        })),
      }, null, 2) + "\n";

      // No lock spans the VMS call. An erasure that wins before this final
      // authorization prevents release of the previously read snapshot.
      const recipient = await withUserLifecycleLocks(prisma, [userId], async (_transaction, users) => {
        const user = users.get(userId);
        if (!isActiveLifecycleUser(user)) throw new InactiveUserError();
        return user.email === profile.email ? user.email : null;
      }, lifecycleTimeouts);

      const response = reply.code(200)
        .header("Content-Disposition", 'attachment; filename="agora-account-export.json"')
        .type("application/json; charset=utf-8")
        .send(file);

      if (recipient !== null) {
        void Promise.resolve().then(async () => {
          const result = mail.reserve(recipient, "export-done");
          if (result.kind === "reserved") {
            await mail.send(result.reservation, { exportedAt });
          }
        }).catch(() => {
          request.log.error({ errorCode: "account_export_notice_failed" }, "Account export notice could not be completed");
        });
      }
      return response;
    } catch (error) {
      if (error instanceof InactiveUserError) setInvalidTokenChallenge(reply);
      throwUserLifecycleTimeout(error);
    }
  });
};

import { z } from "zod";

import type { Dictionary } from "@/lib/i18n";

/* ------------------------------------------------------------------ */
/* The form                                                            */
/* ------------------------------------------------------------------ */

/**
 * A request for a new building, as the form holds it and as the Server Action
 * validates it. The limits are Core's own (`organization-requests/routes.ts`),
 * so a value this accepts is one Core accepts.
 */
export const organizationRequestFormSchema = (t: Dictionary) =>
  z.object({
    /** Required: it becomes the building's name once a superuser approves it. */
    name: z
      .string()
      .trim()
      .min(1, t.auth.requestOrgNameRequired)
      .max(255, t.auth.requestOrgNameTooLong),
    /** Optional: it helps the superuser tell two buildings of one name apart. */
    address: z.string().trim().max(255, t.auth.requestOrgAddressTooLong),
  });

export type OrganizationRequestFormValues = z.infer<
  ReturnType<typeof organizationRequestFormSchema>
>;

/** The body of `POST /organizations/requests`: no address is `null`, not `""`. */
export function toCreateOrganizationRequestBody(values: OrganizationRequestFormValues): {
  name: string;
  address: string | null;
} {
  return { name: values.name, address: values.address === "" ? null : values.address };
}

/* ------------------------------------------------------------------ */
/* Core DTOs                                                           */
/* ------------------------------------------------------------------ */

/**
 * The fields of a Core organization request that this app reads.
 *
 * Accepted shape: `POST /organizations/requests` answers these and more. The
 * rest (reviewer, requester, timestamps of the review) is left out on purpose,
 * so nothing on a screen can come to depend on it.
 */
export const coreOrganizationRequestSchema = z.object({
  id: z.string(),
  organizationName: z.string(),
  address: z.string().nullable(),
  status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
  rejectionReason: z.string().nullable(),
  createdAt: z.string().nullable(),
});

export type CoreOrganizationRequest = z.infer<typeof coreOrganizationRequestSchema>;

/**
 * PROPOSED, not served by Core yet: `GET /organizations/requests/mine`.
 *
 * `canRequestMore` is an answer rather than a limit, so the number of pending
 * requests an account may hold stays a backend rule that can change without a
 * frontend release.
 */
export const coreOwnOrganizationRequestsSchema = z.object({
  items: z.array(coreOrganizationRequestSchema),
  canRequestMore: z.boolean(),
});

/* ------------------------------------------------------------------ */
/* What the screens read                                               */
/* ------------------------------------------------------------------ */

/**
 * Why a building is not usable yet, or will stop being usable.
 *
 * One screen serves all three, so a new reason is a new branch here and not a
 * new page. `scheduled_deletion` has no Core contract yet: it renders, and the
 * mapper below never produces it until Core has a deletion rule to report.
 */
export const organizationLifecycleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("awaiting_approval") }),
  z.object({
    kind: z.literal("rejected"),
    /** Optional: Core requires a reason, but an old row may hold none. */
    reason: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("scheduled_deletion"),
    /** Required: a countdown is the whole point of this state. */
    effectiveAt: z.string(),
  }),
]);

export type OrganizationLifecycle = z.infer<typeof organizationLifecycleSchema>;

export const organizationStatusViewSchema = z.object({
  /** Required: the handle for withdrawing it, and the list key. */
  id: z.string(),
  /** Required: says which building this card is about. */
  name: z.string(),
  /** Optional: a request can be made without one. */
  address: z.string().nullable(),
  /** Required: decides the badge, the explanation and the available action. */
  lifecycle: organizationLifecycleSchema,
  /** Optional: Core's column is nullable, so it is shown only when known. */
  submittedAt: z.string().nullable(),
});

export type OrganizationStatusView = z.infer<typeof organizationStatusViewSchema>;

export type OrganizationRequestsView = {
  items: OrganizationStatusView[];
  /** Whether the form is offered. Decided by Core, not by counting here. */
  canRequestMore: boolean;
  /**
   * False while Core serves no read route: the list is unknown rather than
   * empty, and withdrawing is unavailable for the same reason.
   */
  readable: boolean;
};

/* ------------------------------------------------------------------ */
/* Mappers                                                             */
/* ------------------------------------------------------------------ */

/**
 * Core request -> card, or null when there is nothing to show.
 *
 * An approved request is a real building by now, so it has no card. It can
 * only be read here by an account that has since left that building, and such
 * an account may ask again.
 */
export function toOrganizationStatusView(
  request: CoreOrganizationRequest,
): OrganizationStatusView | null {
  if (request.status === "APPROVED") return null;

  return {
    id: request.id,
    name: request.organizationName,
    address: request.address,
    lifecycle:
      request.status === "PENDING"
        ? { kind: "awaiting_approval" }
        : { kind: "rejected", reason: request.rejectionReason },
    submittedAt: request.createdAt,
  };
}

/**
 * The list for the welcome page. `null` means Core has no read route: offer the
 * form, and let Core's own 409 refuse a request it cannot accept.
 */
export function toOrganizationRequestsView(
  own: z.infer<typeof coreOwnOrganizationRequestsSchema> | null,
): OrganizationRequestsView {
  if (own === null) return { items: [], canRequestMore: true, readable: false };

  return {
    items: own.items.flatMap((request) => toOrganizationStatusView(request) ?? []),
    canRequestMore: own.canRequestMore,
    readable: true,
  };
}

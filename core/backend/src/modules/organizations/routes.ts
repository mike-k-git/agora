import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import type { UnitSummary } from "./repository";
import type { OrganizationsService } from "./service";

function serializeUnit(unit: UnitSummary): {
  id: string;
  name: string | null;
  number: string | null;
} {
  return { id: unit.id, name: unit.name, number: unit.number };
}

const detailErrorSchema = z.object({ detail: z.string() }).strict();

const organizationIdSchema = z.string().uuid();
const unitIdSchema = z.string().uuid();

const organizationSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().max(255).nullable(),
    address: z.string().max(255).nullable(),
  })
  .strict();

const unitSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().max(255).nullable(),
    number: z.string().max(255).nullable(),
  })
  .strict();

const organizationDetailSchema = organizationSchema.extend({
  units: z.array(unitSchema),
});

const trimmedShortString = z.string().trim().min(1).max(255);

const updateOrganizationBodySchema = z
  .object({
    name: trimmedShortString.optional(),
    address: trimmedShortString.nullable().optional(),
  })
  .strict()
  .refine(
    ({ name, address }) => name !== undefined || address !== undefined,
    "Provide at least one of name or address",
  );

const createUnitBodySchema = z
  .object({
    number: trimmedShortString.describe("Unit number, unique within the organization"),
    name: trimmedShortString.optional(),
  })
  .strict();

const updateUnitBodySchema = z
  .object({
    number: trimmedShortString.optional(),
    name: trimmedShortString.optional(),
  })
  .strict()
  .refine(
    ({ number, name }) => number !== undefined || name !== undefined,
    "Provide at least one of number or name",
  );

interface OrganizationsRouteOptions {
  auth: AuthService;
  organizations: OrganizationsService;
}

export const organizationsRoutes: FastifyPluginAsyncZod<
  OrganizationsRouteOptions
> = async (app, { auth, organizations }) => {
  const authenticate = createAuthenticate(auth);

  app.get(
    "/organizations",
    {
      preHandler: authenticate,
      schema: {
        operationId: "listCoreOrganizations",
        summary: "List the organizations visible to the user",
        description:
          "Returns the organizations where the user is an active member or an administrator, for the building switcher.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        response: {
          200: z.array(organizationSchema),
          401: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      return organizations.listVisibleOrganizations(
        request.authentication.userId,
      );
    },
  );

  app.get(
    "/organizations/:organizationId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "getCoreOrganization",
        summary: "Get an organization and its units",
        description:
          "Returns the organization with its unit directory. The user must be an active member or an administrator.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        response: {
          200: organizationDetailSchema,
          401: detailErrorSchema,
          404: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const detail = await organizations.getVisibleOrganization(
        request.authentication.userId,
        request.params.organizationId,
      );

      return {
        id: detail.id,
        name: detail.name,
        address: detail.address,
        units: detail.units.map(serializeUnit),
      };
    },
  );

  app.patch(
    "/organizations/:organizationId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "updateCoreOrganization",
        summary: "Update an organization",
        description:
          "Updates the organization name or address. The user must be an administrator.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        body: updateOrganizationBodySchema,
        response: {
          200: organizationSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          404: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      return organizations.updateOrganization(
        request.authentication.userId,
        request.params.organizationId,
        {
          name: request.body.name,
          address: request.body.address === undefined ? undefined : request.body.address,
        },
      );
    },
  );

  app.post(
    "/organizations/:organizationId/units",
    {
      preHandler: authenticate,
      schema: {
        operationId: "createCoreOrganizationUnit",
        summary: "Create a unit",
        description:
          "Creates a unit in the organization. The user must be an administrator. The unit number must be unique within the organization.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        body: createUnitBodySchema,
        response: {
          201: unitSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          404: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const unit = await organizations.createUnit(
        request.authentication.userId,
        request.params.organizationId,
        {
          number: request.body.number,
          name: request.body.name,
        },
      );

      return reply.code(201).send(serializeUnit(unit));
    },
  );

  app.patch(
    "/units/:unitId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "updateCoreOrganizationUnit",
        summary: "Update a unit",
        description:
          "Updates the unit number or name. The user must be an administrator of the unit's organization.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ unitId: unitIdSchema }).strict(),
        body: updateUnitBodySchema,
        response: {
          200: unitSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          404: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const unit = await organizations.updateUnit(
        request.authentication.userId,
        request.params.unitId,
        {
          number: request.body.number,
          name: request.body.name,
        },
      );

      return serializeUnit(unit);
    },
  );

  app.delete(
    "/units/:unitId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "deleteCoreOrganizationUnit",
        summary: "Delete a unit",
        description:
          "Deletes a unit that no membership or invite references. The user must be an administrator of the unit's organization.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ unitId: unitIdSchema }).strict(),
        response: {
          204: z.null(),
          401: detailErrorSchema,
          404: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      await organizations.deleteUnit(
        request.authentication.userId,
        request.params.unitId,
      );

      return reply.code(204).send(null);
    },
  );

  app.delete(
    "/organizations/:organizationId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "deleteCoreOrganization",
        summary: "Delete an organization",
        description:
          "Deletes an organization with its draft motions, invites, units and administrator assignments. Refused with 409 when a motion went past draft, or when the organization has memberships, proposals or clauses. The user must be an administrator.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        response: {
          204: z.null(),
          400: detailErrorSchema,
          401: detailErrorSchema,
          404: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      await organizations.deleteOrganization(
        request.authentication.userId,
        request.params.organizationId,
      );

      return reply.code(204).send(null);
    },
  );
};
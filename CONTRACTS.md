# Agora API contract index

- [RFC API overview](RFC.md#api) lists the API surface and notes proposed endpoints.
- [Core OpenAPI setup](core/backend/src/openapi.ts) generates schemas from
  registered Fastify routes. In development, use `/api/core/documentation`.
  The [production configuration](docker-compose.prod.yml) disables Swagger and
  [production nginx](infra/nginx/nginx.prod.conf) routes public requests through
  the frontend. The checked-in route schemas describe Core's HTTP interface.
- [VMS API](vms/API.md) describes the service-to-service requests, credentials,
  commitments and receipts. [Versioned fixtures](contracts/vms/) cover the wire
  format and verifier inputs.

## Invitations

See [RFC D10](RFC.md) and [Core's invitation routes](core/backend/src/modules/invitations/routes.ts)
for email normalization and claim behavior.

import { Prisma } from "../../generated/prisma/client";

/** One membership-level rule for notice recipients and roster authorisations.
 * Callers retain their own sampling time/locks. Notices retain tenure identity;
 * rosters separately deduplicate unit/account pairs. #224 is not implemented.
 * SQL fragments are internal identifiers for the test-only function renderer,
 * never caller-controlled SQL. Ordinary runtime values remain bound parameters.
 */
export function eligibleMotionMemberships(input: {
  organizationId: string | Prisma.Sql;
  voteType: string | Prisma.Sql;
  atTime: Date | Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`
    WITH active AS (
      SELECT m.id AS membership_id, m.unit_id, m.user_id, m.type
      FROM memberships m
      JOIN users u ON u.id = m.user_id AND u.anonymized_at IS NULL
      JOIN units unit ON unit.id = m.unit_id AND unit.organization_id = m.organization_id
      WHERE m.organization_id = ${input.organizationId}::uuid
        AND (m.valid_from IS NULL OR m.valid_from <= ${input.atTime}::timestamptz)
        AND (m.valid_to IS NULL OR m.valid_to > ${input.atTime}::timestamptz)
    )
    SELECT a.membership_id, a.unit_id, a.user_id FROM active a
    WHERE EXISTS (SELECT 1 FROM active owner WHERE owner.unit_id = a.unit_id AND owner.type = 'OWNER')
      AND ((${input.voteType}::text = 'OWNER_VOTING' AND a.type = 'OWNER')
        OR (${input.voteType}::text = 'TENANT_VOTING' AND
          (a.type = 'TENANT' OR (a.type = 'OWNER' AND NOT EXISTS
            (SELECT 1 FROM active tenant WHERE tenant.unit_id = a.unit_id AND tenant.type = 'TENANT')))))
  `;
}

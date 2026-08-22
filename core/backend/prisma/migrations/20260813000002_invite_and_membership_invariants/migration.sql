-- Refuse to fold already-duplicated invitations or memberships into the
-- new invariants.
BEGIN;

LOCK TABLE "invites", "memberships" IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "invites"
        WHERE "status" = 'PENDING'
        GROUP BY "organization_id", "email"
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'invitations slice found duplicate pending invites for one organization and email'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260813000002_invite_and_membership_invariants before retrying.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "memberships"
        WHERE "valid_to" IS NULL
          AND "user_id" IS NOT NULL
        GROUP BY "user_id", "unit_id"
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'invitations slice found duplicate active memberships for one user and unit'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260813000002_invite_and_membership_invariants before retrying.';
    END IF;
END $$;

-- CreateIndex: an email may hold at most one pending invite per organization.
CREATE UNIQUE INDEX "invites_organization_id_email_pending_key"
ON "invites"("organization_id", "email")
WHERE "status" = 'PENDING';

-- CreateIndex: a user may hold at most one active membership per unit.
CREATE UNIQUE INDEX "memberships_user_id_unit_id_active_key"
ON "memberships"("user_id", "unit_id")
WHERE "valid_to" IS NULL AND "user_id" IS NOT NULL;

COMMIT;

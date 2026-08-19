-- Refuse to invent organizational state for data written before the
-- organizations/units/memberships slice existed.
BEGIN;

LOCK TABLE "memberships", "invites", "organizations", "users", "super_user"
  IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "invites") THEN
        RAISE EXCEPTION 'organizations migration requires invites to be empty'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260813000000_organizations_units_memberships before retrying.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "memberships"
        WHERE "type" IS NOT NULL
          AND "type" NOT IN ('OWNER', 'TENANT')
    ) THEN
        RAISE EXCEPTION 'organizations migration found memberships.type values other than OWNER or TENANT'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260813000000_organizations_units_memberships before retrying.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "memberships"
        WHERE "type" IS NULL
    ) THEN
        RAISE EXCEPTION 'organizations migration found memberships without a type'
            USING HINT = 'Assign each membership a type, then run prisma migrate resolve --rolled-back 20260813000000_organizations_units_memberships before retrying.';
    END IF;
END $$;

-- CreateEnum
CREATE TYPE "membership_type" AS ENUM ('OWNER', 'TENANT');

-- CreateEnum
CREATE TYPE "invite_status" AS ENUM ('PENDING', 'CLAIMED', 'REVOKED');

-- CreateEnum
CREATE TYPE "organization_request_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable: memberships.type moves from free text to the enum.
ALTER TABLE "memberships"
ALTER COLUMN "type" TYPE "membership_type"
USING ("type"::text::"membership_type"),
ALTER COLUMN "type" SET NOT NULL;

-- AlterTable: organizations gains an address for the building switcher.
ALTER TABLE "organizations"
ADD COLUMN "address" VARCHAR(255);

-- AlterTable: invites gains the claim lifecycle.
ALTER TABLE "invites"
ADD COLUMN "role" "membership_type" NOT NULL,
ADD COLUMN "token_hash" VARCHAR(255) NOT NULL,
ADD COLUMN "status" "invite_status" NOT NULL DEFAULT 'PENDING',
ADD COLUMN "expires_at" TIMESTAMPTZ(6) NOT NULL,
ADD COLUMN "claimed_by_user_id" UUID,
ADD COLUMN "claimed_at" TIMESTAMPTZ(6),
ADD COLUMN "revoked_at" TIMESTAMPTZ(6),
ADD COLUMN "created_at" TIMESTAMPTZ(6),
ADD COLUMN "updated_at" TIMESTAMPTZ(6),
ALTER COLUMN "email" SET NOT NULL,
ALTER COLUMN "organization_id" SET NOT NULL,
ALTER COLUMN "unit_id" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites"("token_hash");

-- CreateIndex
CREATE INDEX "invites_email_idx" ON "invites"("email");

-- CreateIndex
CREATE INDEX "invites_organization_id_status_idx" ON "invites"("organization_id", "status");

-- AddForeignKey
ALTER TABLE "invites"
ADD CONSTRAINT "invites_claimed_by_user_id_fkey"
FOREIGN KEY ("claimed_by_user_id") REFERENCES "users"("id")
ON DELETE NO ACTION ON UPDATE NO ACTION;

-- CreateTable: organization_requests carries the org registration flow.
CREATE TABLE "organization_requests" (
    "id" UUID NOT NULL,
    "requester_user_id" UUID NOT NULL,
    "organization_name" VARCHAR(255) NOT NULL,
    "address" VARCHAR(255),
    "status" "organization_request_status" NOT NULL DEFAULT 'PENDING',
    "reviewed_by_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6),
    CONSTRAINT "organization_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "organization_requests_status_idx" ON "organization_requests"("status");

-- CreateIndex
CREATE INDEX "organization_requests_requester_user_id_status_idx"
ON "organization_requests"("requester_user_id", "status");

-- A user may hold at most one pending registration request. The partial
-- unique index makes the guarantee durable even under concurrency.
CREATE UNIQUE INDEX "organization_requests_pending_requester_key"
ON "organization_requests"("requester_user_id") WHERE "status" = 'PENDING';

-- AddForeignKey
ALTER TABLE "organization_requests"
ADD CONSTRAINT "organization_requests_requester_user_id_fkey"
FOREIGN KEY ("requester_user_id") REFERENCES "users"("id")
ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "organization_requests"
ADD CONSTRAINT "organization_requests_reviewed_by_user_id_fkey"
FOREIGN KEY ("reviewed_by_user_id") REFERENCES "super_user"("id")
ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT;

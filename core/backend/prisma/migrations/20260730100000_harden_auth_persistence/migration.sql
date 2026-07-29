-- Refuse to invent credential state for data written before authentication exists.
BEGIN;

LOCK TABLE "users", "refresh_tokens" IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "refresh_tokens") THEN
        RAISE EXCEPTION 'auth persistence migration requires refresh_tokens to be empty'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260730100000_harden_auth_persistence before retrying.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "users"
        WHERE "email" IS NOT NULL
          AND ("email" = '' OR "email" <> LOWER(BTRIM("email")))
    ) THEN
        RAISE EXCEPTION 'auth persistence migration requires canonical lowercase user emails'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260730100000_harden_auth_persistence before retrying.';
    END IF;

    IF EXISTS (
        SELECT LOWER(BTRIM("email"))
        FROM "users"
        WHERE "email" IS NOT NULL
        GROUP BY LOWER(BTRIM("email"))
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'auth persistence migration found duplicate canonical user emails'
            USING HINT = 'Remediate the data, then run prisma migrate resolve --rolled-back 20260730100000_harden_auth_persistence before retrying.';
    END IF;
END $$;

-- AlterTable
ALTER TABLE "refresh_tokens"
ADD COLUMN "family_id" UUID NOT NULL,
ALTER COLUMN "user_id" SET NOT NULL,
ALTER COLUMN "token_hash" SET NOT NULL,
ALTER COLUMN "expires_at" SET NOT NULL,
ALTER COLUMN "created_at" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- AddConstraint
ALTER TABLE "users"
ADD CONSTRAINT "users_email_canonical_check"
CHECK ("email" IS NULL OR ("email" <> '' AND "email" = LOWER(BTRIM("email"))));

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_revoked_at_idx" ON "refresh_tokens"("family_id", "revoked_at");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");

COMMIT;

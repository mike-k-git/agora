-- Add the explicit account lifecycle state and the immutable erasure journal.
BEGIN;

-- Runtime paths reach these tables in different orders before taking their
-- lifecycle locks. Retry the complete NOWAIT lock set in a subtransaction so
-- no partial table locks are retained while active requests finish. The
-- migration-local lock_timeout is the total retry budget; expiry aborts and
-- rolls back the migration so deployment tooling can retry it.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
    lock_deadline TIMESTAMPTZ :=
        clock_timestamp() + current_setting('lock_timeout')::interval;
BEGIN
    LOOP
        BEGIN
            LOCK TABLE "users", "refresh_tokens", "organization_admins", "memberships"
            IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION
            WHEN lock_not_available THEN
                IF clock_timestamp() >= lock_deadline THEN
                    RAISE EXCEPTION
                        'account erasure migration could not acquire its complete table lock set within %',
                        current_setting('lock_timeout')
                        USING ERRCODE = '55P03',
                              HINT = 'End the blocking transaction and retry deployment. If Prisma recorded this migration as failed, run prisma migrate resolve --rolled-back 20260812170000_add_account_erasure_persistence before prisma migrate deploy.';
                END IF;

                PERFORM pg_sleep(
                    LEAST(
                        0.05,
                        GREATEST(
                            0,
                            EXTRACT(EPOCH FROM lock_deadline - clock_timestamp())
                        )
                    )
                );
        END;
    END LOOP;
END $$;

-- CreateEnum
CREATE TYPE "account_erasure_delivery_status" AS ENUM (
    'pending',
    'delivered',
    'duplicate',
    'blocked'
);

-- AlterTable
ALTER TABLE "users"
ADD COLUMN "anonymized_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "account_erasure_events" (
    "id" UUID NOT NULL,
    "type" VARCHAR(255) NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "subject_id" UUID NOT NULL,
    "erased_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "account_erasure_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "account_erasure_events_type_check"
        CHECK ("type" = 'core.account-erased.v1'),
    CONSTRAINT "account_erasure_events_schema_version_check"
        CHECK ("schema_version" = 1),
    CONSTRAINT "account_erasure_events_erased_at_precision_check"
        CHECK ("erased_at" = date_trunc('milliseconds', "erased_at"))
);

-- CreateTable
CREATE TABLE "account_erasure_deliveries" (
    "event_id" UUID NOT NULL,
    "status" "account_erasure_delivery_status" NOT NULL,

    CONSTRAINT "account_erasure_deliveries_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_erasure_events_subject_id_key"
ON "account_erasure_events"("subject_id");

-- CreateIndex
CREATE INDEX "account_erasure_deliveries_status_event_id_idx"
ON "account_erasure_deliveries"("status", "event_id");

-- CreateIndex
CREATE INDEX "organization_admins_user_id_idx"
ON "organization_admins"("user_id");

-- CreateIndex
CREATE INDEX "memberships_user_id_valid_to_idx"
ON "memberships"("user_id", "valid_to");

-- Normalize the runtime's legacy email-null state into complete D11 erasure.
WITH "migration_clock" AS (
    SELECT date_trunc('milliseconds', statement_timestamp()) AS "migrated_at"
),
"legacy_users" AS (
    SELECT "users"."id",
           date_trunc(
               'milliseconds',
               COALESCE(
                   "users"."updated_at",
                   "users"."created_at",
                   "migration_clock"."migrated_at"
               )
           ) AS "erased_at"
    FROM "users"
    CROSS JOIN "migration_clock"
    WHERE "users"."email" IS NULL
)
UPDATE "users"
SET "email" = NULL,
    "first_name" = NULL,
    "last_name" = NULL,
    "password_hash" = NULL,
    "oauth_provider" = NULL,
    "oauth_subject" = NULL,
    "totp_secret" = NULL,
    "anonymized_at" = "legacy_users"."erased_at",
    "updated_at" = "legacy_users"."erased_at"
FROM "legacy_users"
WHERE "users"."id" = "legacy_users"."id";

DELETE FROM "refresh_tokens"
USING "users"
WHERE "refresh_tokens"."user_id" = "users"."id"
  AND "users"."anonymized_at" IS NOT NULL;

DELETE FROM "organization_admins"
USING "users"
WHERE "organization_admins"."user_id" = "users"."id"
  AND "users"."anonymized_at" IS NOT NULL;

UPDATE "memberships"
SET "valid_to" = "users"."anonymized_at",
    "updated_at" = "users"."anonymized_at"
FROM "users"
WHERE "memberships"."user_id" = "users"."id"
  AND "users"."anonymized_at" IS NOT NULL
  AND "memberships"."valid_to" IS NULL;

INSERT INTO "account_erasure_events"
    ("id", "type", "schema_version", "subject_id", "erased_at")
SELECT gen_random_uuid(),
       'core.account-erased.v1',
       1,
       "users"."id",
       "users"."anonymized_at"
FROM "users"
WHERE "users"."anonymized_at" IS NOT NULL;

INSERT INTO "account_erasure_deliveries" ("event_id", "status")
SELECT "id", 'pending'::"account_erasure_delivery_status"
FROM "account_erasure_events";

-- Replace only the refresh-token FK policy as D11 defense in depth.
ALTER TABLE "refresh_tokens"
DROP CONSTRAINT "refresh_tokens_user_id_fkey";

ALTER TABLE "refresh_tokens"
ADD CONSTRAINT "refresh_tokens_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id")
ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "account_erasure_events"
ADD CONSTRAINT "account_erasure_events_subject_id_fkey"
FOREIGN KEY ("subject_id") REFERENCES "users"("id")
ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "account_erasure_deliveries"
ADD CONSTRAINT "account_erasure_deliveries_event_id_fkey"
FOREIGN KEY ("event_id") REFERENCES "account_erasure_events"("id")
ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "users"
ADD CONSTRAINT "users_anonymized_state_check"
CHECK (
    "anonymized_at" IS NULL OR (
        "email" IS NULL
        AND "first_name" IS NULL
        AND "last_name" IS NULL
        AND "password_hash" IS NULL
        AND "oauth_provider" IS NULL
        AND "oauth_subject" IS NULL
        AND "totp_secret" IS NULL
    )
);

CREATE FUNCTION "prevent_account_reactivation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."anonymized_at" IS NOT NULL
       AND NEW."anonymized_at" IS DISTINCT FROM OLD."anonymized_at" THEN
        RAISE EXCEPTION 'account erasure is irreversible'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "users_prevent_reactivation"
BEFORE UPDATE ON "users"
FOR EACH ROW
EXECUTE FUNCTION "prevent_account_reactivation"();

-- Immutable journal payloads survive retries, restore replay, and delivery-state changes.
CREATE FUNCTION "prevent_account_erasure_event_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'account erasure events are immutable'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "account_erasure_events_immutable"
BEFORE UPDATE OR DELETE ON "account_erasure_events"
FOR EACH ROW
EXECUTE FUNCTION "prevent_account_erasure_event_mutation"();

CREATE FUNCTION "require_account_erasure_delivery"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "account_erasure_deliveries"
        WHERE "event_id" = NEW."id"
    ) THEN
        RAISE EXCEPTION 'account erasure event requires delivery state'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "account_erasure_events_require_delivery"
AFTER INSERT ON "account_erasure_events"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "require_account_erasure_delivery"();

CREATE FUNCTION "prevent_account_erasure_delivery_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'account erasure delivery state cannot be deleted'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "account_erasure_deliveries_immutable"
BEFORE DELETE ON "account_erasure_deliveries"
FOR EACH ROW
EXECUTE FUNCTION "prevent_account_erasure_delivery_delete"();

CREATE FUNCTION "prevent_account_erasure_delivery_reassignment"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."event_id" IS DISTINCT FROM OLD."event_id" THEN
        RAISE EXCEPTION 'account erasure delivery cannot be reassigned'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "account_erasure_deliveries_fixed_event"
BEFORE UPDATE OF "event_id" ON "account_erasure_deliveries"
FOR EACH ROW
EXECUTE FUNCTION "prevent_account_erasure_delivery_reassignment"();

COMMIT;

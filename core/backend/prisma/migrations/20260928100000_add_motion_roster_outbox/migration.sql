BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
    lock_deadline TIMESTAMPTZ :=
        clock_timestamp() + current_setting('lock_timeout')::interval;
BEGIN
    LOOP
        BEGIN
            LOCK TABLE "users", "organizations", "units", "motions"
            IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION
            WHEN lock_not_available THEN
                IF clock_timestamp() >= lock_deadline THEN
                    RAISE EXCEPTION
                        'motion persistence migration could not acquire its complete table lock set within %',
                        current_setting('lock_timeout')
                        USING ERRCODE = '55P03',
                              HINT = 'End the blocking transaction and retry deployment. If Prisma recorded this migration as failed, run prisma migrate resolve --rolled-back 20260928100000_add_motion_roster_outbox before prisma migrate deploy.';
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

CREATE TYPE "quorum_basis" AS ENUM ('headcount');
CREATE TYPE "motion_command_type" AS ENUM ('open', 'seal', 'cancel');
CREATE TYPE "motion_command_status" AS ENUM ('pending', 'delivered', 'blocked');

ALTER TABLE "motions"
    ADD COLUMN "cancel_reason" TEXT,
    ADD COLUMN "cancelled_at" TIMESTAMPTZ(6),
    ADD COLUMN "cancelled_by_user_id" UUID;

CREATE TABLE "motion_roster_snapshots" (
    "motion_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "passing_threshold" NUMERIC(5, 4) NOT NULL,
    "quorum_basis" "quorum_basis" NOT NULL,
    "quorum_threshold" NUMERIC(5, 4) NOT NULL,
    "frozen_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "motion_roster_snapshots_pkey" PRIMARY KEY ("motion_id"),
    CONSTRAINT "motion_roster_snapshots_passing_threshold_check"
        CHECK ("passing_threshold" > 0 AND "passing_threshold" <= 1),
    CONSTRAINT "motion_roster_snapshots_quorum_threshold_check"
        CHECK ("quorum_threshold" >= 0 AND "quorum_threshold" <= 1)
);

CREATE TABLE "motion_roster_units" (
    "id" UUID NOT NULL,
    "motion_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "weight" NUMERIC(10, 4) NOT NULL,

    CONSTRAINT "motion_roster_units_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "motion_roster_units_weight_check" CHECK ("weight" > 0)
);

CREATE TABLE "motion_roster_authorizations" (
    "id" UUID NOT NULL,
    "roster_unit_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "motion_roster_authorizations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "motion_commands" (
    "id" UUID NOT NULL,
    "motion_id" UUID NOT NULL,
    "type" "motion_command_type" NOT NULL,
    "status" "motion_command_status" NOT NULL DEFAULT 'pending',
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_error_code" VARCHAR(255),
    "created_at" TIMESTAMPTZ(6) NOT NULL,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "motion_commands_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "motion_commands_attempt_count_check" CHECK ("attempt_count" >= 0),
    CONSTRAINT "motion_commands_completion_check" CHECK (
        ("status" = 'pending' AND "completed_at" IS NULL)
        OR ("status" IN ('delivered', 'blocked') AND "completed_at" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "motion_roster_units_motion_id_unit_id_key"
    ON "motion_roster_units"("motion_id", "unit_id");

CREATE UNIQUE INDEX "motion_roster_authorizations_roster_unit_id_user_id_key"
    ON "motion_roster_authorizations"("roster_unit_id", "user_id");

CREATE INDEX "motion_roster_authorizations_user_id_idx"
    ON "motion_roster_authorizations"("user_id");

CREATE UNIQUE INDEX "motion_commands_motion_id_type_key"
    ON "motion_commands"("motion_id", "type");

CREATE INDEX "motion_commands_status_next_attempt_id_idx"
    ON "motion_commands"("status", "next_attempt_at", "id");

ALTER TABLE "motions"
    ADD CONSTRAINT "motions_cancelled_by_user_id_fkey"
    FOREIGN KEY ("cancelled_by_user_id") REFERENCES "users"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "motion_roster_snapshots"
    ADD CONSTRAINT "motion_roster_snapshots_motion_id_fkey"
    FOREIGN KEY ("motion_id") REFERENCES "motions"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION,
    ADD CONSTRAINT "motion_roster_snapshots_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "motion_roster_units"
    ADD CONSTRAINT "motion_roster_units_motion_id_fkey"
    FOREIGN KEY ("motion_id") REFERENCES "motion_roster_snapshots"("motion_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION,
    ADD CONSTRAINT "motion_roster_units_unit_id_fkey"
    FOREIGN KEY ("unit_id") REFERENCES "units"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "motion_roster_authorizations"
    ADD CONSTRAINT "motion_roster_authorizations_roster_unit_id_fkey"
    FOREIGN KEY ("roster_unit_id") REFERENCES "motion_roster_units"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION,
    ADD CONSTRAINT "motion_roster_authorizations_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "motion_commands"
    ADD CONSTRAINT "motion_commands_motion_id_fkey"
    FOREIGN KEY ("motion_id") REFERENCES "motions"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

CREATE FUNCTION "validate_motion_roster_snapshot_organization"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "motions"
        WHERE "id" = NEW."motion_id"
          AND "organization_id" = NEW."organization_id"
    ) THEN
        RAISE EXCEPTION 'motion roster snapshot organization does not match motion'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "motion_roster_snapshots_organization_check"
BEFORE INSERT ON "motion_roster_snapshots"
FOR EACH ROW
EXECUTE FUNCTION "validate_motion_roster_snapshot_organization"();

CREATE FUNCTION "validate_motion_roster_unit_organization"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "motion_roster_snapshots" AS snapshots
        INNER JOIN "units"
            ON "units"."id" = NEW."unit_id"
           AND "units"."organization_id" = snapshots."organization_id"
        WHERE snapshots."motion_id" = NEW."motion_id"
    ) THEN
        RAISE EXCEPTION 'motion roster unit organization does not match snapshot'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "motion_roster_units_organization_check"
BEFORE INSERT ON "motion_roster_units"
FOR EACH ROW
EXECUTE FUNCTION "validate_motion_roster_unit_organization"();

CREATE FUNCTION "prevent_motion_snapshot_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'motion roster snapshots are immutable'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "motion_roster_snapshots_immutable"
BEFORE UPDATE OR DELETE ON "motion_roster_snapshots"
FOR EACH ROW
EXECUTE FUNCTION "prevent_motion_snapshot_mutation"();

CREATE TRIGGER "motion_roster_units_immutable"
BEFORE UPDATE OR DELETE ON "motion_roster_units"
FOR EACH ROW
EXECUTE FUNCTION "prevent_motion_snapshot_mutation"();

CREATE TRIGGER "motion_roster_authorizations_immutable"
BEFORE UPDATE OR DELETE ON "motion_roster_authorizations"
FOR EACH ROW
EXECUTE FUNCTION "prevent_motion_snapshot_mutation"();

CREATE FUNCTION "prevent_committed_motion_roster_unit_insert"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "motion_commands"
        WHERE "motion_id" = NEW."motion_id"
          AND "type" = 'open'
    ) THEN
        RAISE EXCEPTION 'a committed motion roster cannot gain units'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "motion_roster_units_no_extension"
BEFORE INSERT ON "motion_roster_units"
FOR EACH ROW
EXECUTE FUNCTION "prevent_committed_motion_roster_unit_insert"();

CREATE FUNCTION "prevent_committed_motion_roster_authorization_insert"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "motion_roster_units" AS roster_units
        INNER JOIN "motion_commands" AS commands
            ON commands."motion_id" = roster_units."motion_id"
           AND commands."type" = 'open'
        WHERE roster_units."id" = NEW."roster_unit_id"
    ) THEN
        RAISE EXCEPTION 'a committed motion roster cannot gain authorizations'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "motion_roster_authorizations_no_extension"
BEFORE INSERT ON "motion_roster_authorizations"
FOR EACH ROW
EXECUTE FUNCTION "prevent_committed_motion_roster_authorization_insert"();

CREATE FUNCTION "prevent_motion_command_identity_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."motion_id" IS DISTINCT FROM OLD."motion_id"
       OR NEW."type" IS DISTINCT FROM OLD."type"
       OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'motion command identity is immutable'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "motion_commands_fixed_identity"
BEFORE UPDATE ON "motion_commands"
FOR EACH ROW
EXECUTE FUNCTION "prevent_motion_command_identity_mutation"();

CREATE FUNCTION "prevent_motion_command_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'motion commands cannot be deleted'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "motion_commands_immutable"
BEFORE DELETE ON "motion_commands"
FOR EACH ROW
EXECUTE FUNCTION "prevent_motion_command_delete"();

CREATE FUNCTION "require_complete_motion_open"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."type" <> 'open' THEN
        RETURN NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "motion_roster_snapshots"
        WHERE "motion_id" = NEW."motion_id"
    ) OR NOT EXISTS (
        SELECT 1 FROM "motion_roster_units"
        WHERE "motion_id" = NEW."motion_id"
    ) OR EXISTS (
        SELECT 1
        FROM "motion_roster_units" AS roster_units
        WHERE roster_units."motion_id" = NEW."motion_id"
          AND NOT EXISTS (
              SELECT 1
              FROM "motion_roster_authorizations" AS authorizations
              WHERE authorizations."roster_unit_id" = roster_units."id"
          )
    ) THEN
        RAISE EXCEPTION 'open command requires a complete frozen roster'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "motion_commands_require_complete_open"
AFTER INSERT ON "motion_commands"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "require_complete_motion_open"();

CREATE FUNCTION "require_motion_snapshot_open_command"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "motion_commands"
        WHERE "motion_id" = NEW."motion_id"
          AND "type" = 'open'
    ) THEN
        RAISE EXCEPTION 'motion roster snapshot requires an open command'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "motion_roster_snapshots_require_open_command"
AFTER INSERT ON "motion_roster_snapshots"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "require_motion_snapshot_open_command"();

COMMIT;

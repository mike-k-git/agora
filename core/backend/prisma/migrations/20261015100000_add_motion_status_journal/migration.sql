-- #170 / RFC I1: record lifecycle changes without fabricating legacy history.
BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE deadline TIMESTAMPTZ := clock_timestamp() + interval '5 seconds';
BEGIN
    LOOP
        BEGIN
            LOCK TABLE users, motions, motion_roster_snapshots, motion_roster_units,
                motion_roster_authorizations, motion_commands, clauses
                IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            IF clock_timestamp() >= deadline THEN
                RAISE EXCEPTION 'motion journal migration lock timeout'
                    USING ERRCODE = '55P03',
                    HINT = 'End the blocking transaction and retry deployment. If Prisma recorded this migration as failed, resolve 20261015100000_add_motion_status_journal as rolled back before redeploying.';
            END IF;
            PERFORM pg_sleep(0.05);
        END;
    END LOOP;
END $$;

CREATE TABLE motion_status_transitions (
    id BIGSERIAL PRIMARY KEY,
    motion_id UUID NOT NULL,
    previous_status motion_status,
    new_status motion_status,
    actor_user_id UUID,
    changed_at TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT motion_status_transitions_motion_id_fkey
        FOREIGN KEY (motion_id) REFERENCES motions(id) ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT motion_status_transitions_actor_user_id_fkey
        FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT motion_status_transitions_change_check
        CHECK (previous_status IS DISTINCT FROM new_status)
);

CREATE INDEX motion_status_transitions_motion_id_id_idx
    ON motion_status_transitions(motion_id, id);

CREATE FUNCTION stamp_motion_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Once preparation has begun, returning to an editable/deletable draft
    -- would leave history attached to a draft and bypass the deletion boundary.
    IF NEW.status = 'DRAFT' THEN
        RAISE EXCEPTION 'a motion cannot return to draft' USING ERRCODE = '55000';
    END IF;
    -- In particular, unknown cancellation metadata must stay NULL permanently.
    IF OLD.status = 'CANCELLED_BY_ADMIN' THEN
        RAISE EXCEPTION 'an admin-cancelled motion cannot change status' USING ERRCODE = '55000';
    END IF;
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
END $$;

CREATE TRIGGER motions_stamp_status_transition
BEFORE UPDATE ON motions
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION stamp_motion_status_transition();

CREATE FUNCTION record_motion_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO motion_status_transitions
        (motion_id, previous_status, new_status, actor_user_id, changed_at)
    VALUES
        (NEW.id, OLD.status, NEW.status,
         NULLIF(current_setting('agora.motion_status_actor', true), '')::uuid,
         NEW.updated_at);
    RETURN NULL;
END $$;

CREATE TRIGGER motions_record_status_transition
AFTER UPDATE ON motions
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION record_motion_status_transition();

CREATE FUNCTION protect_motion_status_transitions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'motion status transitions are append-only' USING ERRCODE = '55000';
END $$;

CREATE TRIGGER motion_status_transitions_immutable
BEFORE UPDATE OR DELETE ON motion_status_transitions
FOR EACH ROW EXECUTE FUNCTION protect_motion_status_transitions();

CREATE FUNCTION protect_motion_cancellation_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.cancel_reason IS NOT NULL OR NEW.cancelled_at IS NOT NULL
            OR NEW.cancelled_by_user_id IS NOT NULL THEN
            RAISE EXCEPTION 'cancellation metadata requires an existing published or open motion'
                USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason
        OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
        OR NEW.cancelled_by_user_id IS DISTINCT FROM OLD.cancelled_by_user_id THEN
        IF OLD.status IS NULL OR OLD.status NOT IN ('PUBLISHED', 'OPEN')
            OR NEW.status IS NULL OR NEW.status NOT IN ('PUBLISHED', 'OPEN')
            OR OLD.cancel_reason IS NOT NULL OR OLD.cancelled_at IS NOT NULL
            OR OLD.cancelled_by_user_id IS NOT NULL
            OR NEW.cancel_reason IS NULL OR NEW.cancelled_at IS NULL
            OR NEW.cancelled_by_user_id IS NULL THEN
            -- One request owns the complete triple. Legacy partial metadata
            -- remains immutable; filling its gaps would invent request history.
            RAISE EXCEPTION 'cancellation metadata is one complete write-once request'
                USING ERRCODE = '55000';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER motions_cancellation_metadata_write_once
BEFORE INSERT OR UPDATE ON motions
FOR EACH ROW EXECUTE FUNCTION protect_motion_cancellation_metadata();

CREATE FUNCTION prevent_non_draft_motion_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status IS DISTINCT FROM 'DRAFT'::motion_status THEN
        RAISE EXCEPTION 'only draft motions may be deleted' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
END $$;

-- The common history-trigger suffix also supports isolated test cleanup.
CREATE TRIGGER motions_immutable BEFORE DELETE ON motions
FOR EACH ROW EXECUTE FUNCTION prevent_non_draft_motion_delete();

CREATE FUNCTION require_post_draft_motion_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target UUID; parent_status motion_status;
BEGIN
    IF TG_TABLE_NAME = 'clauses' THEN
        target := NEW.created_by_motion_id;
    ELSIF TG_TABLE_NAME = 'motion_roster_authorizations' THEN
        SELECT motion_id INTO target FROM motion_roster_units WHERE id = NEW.roster_unit_id;
    ELSE
        target := NEW.motion_id;
    END IF;
    IF target IS NULL THEN RETURN NEW; END IF;
    -- Take the same identity lock a FK would take, before checking status. A
    -- concurrent key replacement must not substitute a DRAFT after this check.
    SELECT status INTO parent_status FROM motions WHERE id = target FOR KEY SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'motion history requires an existing motion' USING ERRCODE = '23503';
    END IF;
    IF parent_status = 'DRAFT' THEN
        RAISE EXCEPTION 'motion history cannot reference a draft' USING ERRCODE = '23514';
    END IF;
    -- Key-share permits ordinary lifecycle updates. Returning to DRAFT and
    -- deleting a non-draft are prohibited; the checked identity stays stable.
    RETURN NEW;
END $$;

CREATE TRIGGER motion_roster_snapshots_after_draft BEFORE INSERT ON motion_roster_snapshots
FOR EACH ROW EXECUTE FUNCTION require_post_draft_motion_history();
CREATE TRIGGER motion_roster_units_after_draft BEFORE INSERT ON motion_roster_units
FOR EACH ROW EXECUTE FUNCTION require_post_draft_motion_history();
CREATE TRIGGER motion_roster_authorizations_after_draft BEFORE INSERT ON motion_roster_authorizations
FOR EACH ROW EXECUTE FUNCTION require_post_draft_motion_history();
CREATE TRIGGER motion_commands_after_draft BEFORE INSERT ON motion_commands
FOR EACH ROW EXECUTE FUNCTION require_post_draft_motion_history();
CREATE TRIGGER motion_status_transitions_after_draft BEFORE INSERT ON motion_status_transitions
FOR EACH ROW EXECUTE FUNCTION require_post_draft_motion_history();
CREATE TRIGGER clauses_created_by_motion_after_draft
BEFORE INSERT OR UPDATE OF created_by_motion_id ON clauses
FOR EACH ROW EXECUTE FUNCTION require_post_draft_motion_history();

COMMIT;

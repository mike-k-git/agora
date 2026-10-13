-- #170 acceptance candidate, NOT a Prisma migration. Installed only in
-- disposable databases by motion-status-journal-candidate.test.ts.
-- Cancellation/deletion policy and the RFC amendment still need agreement.
BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE deadline TIMESTAMPTZ := clock_timestamp() + interval '5 seconds';
BEGIN
    LOOP
        BEGIN
            LOCK TABLE users, motions IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            IF clock_timestamp() >= deadline THEN
                RAISE EXCEPTION 'motion journal candidate lock timeout'
                    USING ERRCODE = '55P03';
            END IF;
            PERFORM pg_sleep(0.05);
        END;
    END LOOP;
END $$;

CREATE TABLE motion_status_transitions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    motion_id UUID NOT NULL REFERENCES motions(id) ON DELETE NO ACTION ON UPDATE NO ACTION,
    previous_status motion_status,
    new_status motion_status,
    actor_user_id UUID REFERENCES users(id) ON DELETE NO ACTION ON UPDATE NO ACTION,
    changed_at TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT motion_status_transitions_change_check
        CHECK (previous_status IS DISTINCT FROM new_status)
);

CREATE INDEX motion_status_transitions_motion_id_id_idx
    ON motion_status_transitions(motion_id, id);

CREATE FUNCTION stamp_motion_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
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

COMMIT;

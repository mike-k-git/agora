-- Inactive #210 first slice. No inferred/backfilled confirmation timestamps.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Acquire the whole domain/command/attempt lock set without retaining a partial
-- set while waiting on active motion-before-command transactions.
DO $$
DECLARE deadline TIMESTAMPTZ := clock_timestamp() + interval '5 seconds';
BEGIN
    LOOP
        BEGIN
            LOCK TABLE motions, motion_commands, delivery_attempts, delivery_recovery_requests
                IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            IF clock_timestamp() >= deadline THEN
                RAISE EXCEPTION 'OPEN confirmation migration lock timeout' USING ERRCODE = '55P03';
            END IF;
            PERFORM pg_sleep(0.05);
        END;
    END LOOP;
END $$;
CREATE FUNCTION open_confirmation_is_timely(accepted_at TIMESTAMPTZ, closes_at TIMESTAMPTZ)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE STRICT AS 'SELECT accepted_at < closes_at';
ALTER TABLE motion_commands
    ADD COLUMN first_confirmed_at TIMESTAMPTZ(6),
    ADD COLUMN first_confirmation_timely BOOLEAN,
    ADD CONSTRAINT motion_commands_confirmation_check CHECK (
        (first_confirmed_at IS NULL AND first_confirmation_timely IS NULL)
        OR (type = 'open' AND provider_tx_hash IS NOT NULL
            AND first_confirmed_at IS NOT NULL AND first_confirmation_timely IS NOT NULL)
    );

CREATE FUNCTION protect_open_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.first_confirmed_at IS NOT NULL AND
        (NEW.first_confirmed_at IS DISTINCT FROM OLD.first_confirmed_at
         OR NEW.first_confirmation_timely IS DISTINCT FROM OLD.first_confirmation_timely) THEN
        RAISE EXCEPTION 'first OPEN confirmation is write-once' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER motion_commands_confirmation_write_once BEFORE UPDATE ON motion_commands
    FOR EACH ROW EXECUTE FUNCTION protect_open_confirmation();

CREATE FUNCTION protect_confirmed_motion_deadline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.closes_at IS DISTINCT FROM OLD.closes_at AND EXISTS (
        SELECT 1 FROM motion_commands WHERE motion_id = OLD.id AND first_confirmed_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'confirmed OPEN deadline is immutable' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER motions_confirmed_deadline_write_once BEFORE UPDATE ON motions
    FOR EACH ROW EXECUTE FUNCTION protect_confirmed_motion_deadline();

-- Also the durable stop intent. A jobless motion needs no fictitious OPEN job.
CREATE TABLE motion_cancellation_requests (
    id UUID PRIMARY KEY,
    motion_id UUID NOT NULL UNIQUE,
    expected_fence VARCHAR(64) NOT NULL CHECK (expected_fence ~ '^[0-9a-f]{64}$'),
    reason_code VARCHAR(64) NOT NULL CHECK (reason_code = 'voting_never_opened'),
    actor_uid INTEGER NOT NULL CHECK (actor_uid >= 0),
    actor_gid INTEGER NOT NULL CHECK (actor_gid >= 0),
    route VARCHAR(16) NOT NULL CHECK (route IN ('local', 'remote')),
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT motion_cancellation_requests_motion_id_fkey FOREIGN KEY (motion_id)
        REFERENCES motions(id) ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE FUNCTION protect_motion_cancellation_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'operator cancellation audit and stop intent are immutable' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER motion_cancellation_requests_immutable BEFORE UPDATE OR DELETE ON motion_cancellation_requests
    FOR EACH ROW EXECUTE FUNCTION protect_motion_cancellation_request();

-- Final dispatch permission serializes on the same command as cancellation.
-- This also fences direct outbox callers and already-claimed workers. No lease,
-- requeue or heartbeat can remove the immutable motion-targeted stop intent.
CREATE FUNCTION guard_stopped_open_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target UUID;
BEGIN
    IF NEW.motion_command_id IS NULL OR NEW.state <> 'dispatching' THEN RETURN NEW; END IF;
    SELECT motion_id INTO target FROM motion_commands
        WHERE id = NEW.motion_command_id AND type = 'open' FOR UPDATE;
    IF target IS NOT NULL AND EXISTS (
        SELECT 1 FROM motion_cancellation_requests WHERE motion_id = target
    ) THEN
        RAISE EXCEPTION 'operator cancellation forbids OPEN dispatch' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER delivery_attempts_stop_guard BEFORE INSERT OR UPDATE ON delivery_attempts
    FOR EACH ROW EXECUTE FUNCTION guard_stopped_open_dispatch();
COMMIT;

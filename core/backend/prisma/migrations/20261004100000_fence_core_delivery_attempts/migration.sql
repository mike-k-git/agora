BEGIN;

SET LOCAL lock_timeout = '5s';

-- Acquire the complete lock set without retaining partial locks while waiting.
DO $$
DECLARE deadline TIMESTAMPTZ := clock_timestamp() + interval '5 seconds';
BEGIN
    LOOP
        BEGIN
            LOCK TABLE account_erasure_deliveries, motion_commands
                IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            IF clock_timestamp() >= deadline THEN
                RAISE EXCEPTION 'delivery fencing migration lock timeout'
                    USING ERRCODE = '55P03';
            END IF;
            PERFORM pg_sleep(0.05);
        END;
    END LOOP;
END $$;

CREATE TYPE delivery_attempt_state AS ENUM
    ('claimed', 'dispatching', 'unresolved', 'responded');

ALTER TABLE account_erasure_deliveries
    ADD COLUMN lease_token UUID,
    ADD COLUMN lease_expires_at TIMESTAMPTZ(6),
    ADD CONSTRAINT account_erasure_deliveries_lease_check CHECK (
        (lease_token IS NULL AND lease_expires_at IS NULL)
        OR (status = 'pending' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    ),
    ADD CONSTRAINT account_erasure_deliveries_attempt_count_check CHECK (attempt_count >= 0);

ALTER TABLE motion_commands
    ADD COLUMN lease_token UUID,
    ADD COLUMN lease_expires_at TIMESTAMPTZ(6),
    ADD CONSTRAINT motion_commands_lease_check CHECK (
        (lease_token IS NULL AND lease_expires_at IS NULL)
        OR (status = 'pending' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    );

CREATE TABLE delivery_attempts (
    id UUID PRIMARY KEY,
    motion_command_id UUID,
    erasure_event_id UUID,
    state delivery_attempt_state NOT NULL DEFAULT 'claimed',
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    initial_lease_expires_at TIMESTAMPTZ(6),
    dispatch_started_at TIMESTAMPTZ(6),
    observed_at TIMESTAMPTZ(6),
    outcome VARCHAR(255),
    error_code VARCHAR(255),
    legacy BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT delivery_attempts_motion_command_id_fkey
        FOREIGN KEY (motion_command_id) REFERENCES motion_commands(id),
    CONSTRAINT delivery_attempts_erasure_event_id_fkey
        FOREIGN KEY (erasure_event_id) REFERENCES account_erasure_deliveries(event_id),
    CONSTRAINT delivery_attempts_one_job_check CHECK (
        (motion_command_id IS NOT NULL) <> (erasure_event_id IS NOT NULL)
    ),
    CONSTRAINT delivery_attempts_lease_check CHECK (
        (legacy AND initial_lease_expires_at IS NULL)
        OR (NOT legacy AND initial_lease_expires_at IS NOT NULL AND initial_lease_expires_at > created_at)
    ),
    CONSTRAINT delivery_attempts_phase_check CHECK (
        (legacy AND state = 'unresolved' AND dispatch_started_at IS NULL
            AND observed_at IS NULL AND outcome IS NULL AND error_code IS NULL)
        OR (NOT legacy AND (
            (state = 'claimed' AND dispatch_started_at IS NULL
                AND observed_at IS NULL AND outcome IS NULL AND error_code IS NULL)
            OR (state = 'dispatching' AND dispatch_started_at IS NOT NULL
                AND observed_at IS NULL AND outcome IS NULL AND error_code IS NULL)
            OR (state = 'unresolved' AND dispatch_started_at IS NOT NULL AND (
                (observed_at IS NULL AND outcome IS NULL AND error_code IS NULL)
                OR (observed_at IS NOT NULL AND outcome IS NOT NULL AND outcome = 'retry' AND error_code IS NOT NULL)
            ))
            OR (state = 'responded' AND dispatch_started_at IS NOT NULL
                AND observed_at IS NOT NULL AND outcome IS NOT NULL AND outcome IN ('delivered', 'duplicate', 'blocked')
                AND ((outcome = 'blocked' AND error_code IS NOT NULL)
                    OR (outcome IN ('delivered', 'duplicate') AND error_code IS NULL)))
        ))
    ),
    CONSTRAINT delivery_attempts_time_check CHECK (
        (dispatch_started_at IS NULL OR dispatch_started_at >= created_at)
        AND (observed_at IS NULL OR observed_at >= dispatch_started_at)
    ),
    CONSTRAINT delivery_attempts_error_code_check CHECK (
        error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]{0,254}$'
    )
);

CREATE INDEX delivery_attempts_motion_created_idx ON delivery_attempts(motion_command_id, created_at);
CREATE INDEX delivery_attempts_erasure_created_idx ON delivery_attempts(erasure_event_id, created_at);

-- Existing rows have no explicit dispatch-permission history. Even a zero
-- counter is not such a history. Preserve uncertainty for every legacy job
-- without inventing a dispatch timestamp, deadline, response, or generation.
INSERT INTO delivery_attempts(id, motion_command_id, state, legacy)
    SELECT gen_random_uuid(), id, 'unresolved', true
    FROM motion_commands;
INSERT INTO delivery_attempts(id, erasure_event_id, state, legacy)
    SELECT gen_random_uuid(), event_id, 'unresolved', true
    FROM account_erasure_deliveries;

CREATE FUNCTION protect_delivery_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'delivery attempt history cannot be deleted' USING ERRCODE = '55000';
    END IF;
    IF OLD.legacy OR OLD.observed_at IS NOT NULL
       OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.motion_command_id IS DISTINCT FROM OLD.motion_command_id
       OR NEW.erasure_event_id IS DISTINCT FROM OLD.erasure_event_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.initial_lease_expires_at IS DISTINCT FROM OLD.initial_lease_expires_at
       OR NEW.legacy IS DISTINCT FROM OLD.legacy
       OR (OLD.dispatch_started_at IS NOT NULL
           AND NEW.dispatch_started_at IS DISTINCT FROM OLD.dispatch_started_at)
       OR NOT (
           (OLD.state = 'claimed' AND NEW.state = 'dispatching')
           OR (OLD.state = 'dispatching' AND NEW.state IN ('unresolved', 'responded'))
           OR (OLD.state = 'unresolved' AND NEW.state IN ('unresolved', 'responded'))
       ) THEN
        RAISE EXCEPTION 'delivery attempt identity, observation, and phase history are immutable'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER delivery_attempts_immutable BEFORE UPDATE OR DELETE ON delivery_attempts
    FOR EACH ROW EXECUTE FUNCTION protect_delivery_attempt();

CREATE FUNCTION require_delivery_lease_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.lease_token IS NULL THEN RETURN NULL; END IF;
    IF TG_TABLE_NAME = 'motion_commands' THEN
        IF EXISTS (SELECT 1 FROM delivery_attempts
            WHERE id = NEW.lease_token AND motion_command_id = NEW.id AND NOT legacy) THEN
            RETURN NULL;
        END IF;
    ELSE
        IF EXISTS (SELECT 1 FROM delivery_attempts
            WHERE id = NEW.lease_token AND erasure_event_id = NEW.event_id AND NOT legacy) THEN
            RETURN NULL;
        END IF;
    END IF;
    RAISE EXCEPTION 'delivery lease requires its matching durable attempt' USING ERRCODE = '23514';
END $$;

CREATE CONSTRAINT TRIGGER motion_commands_require_lease_attempt
    AFTER INSERT OR UPDATE ON motion_commands DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION require_delivery_lease_attempt();
CREATE CONSTRAINT TRIGGER account_erasure_deliveries_require_lease_attempt
    AFTER INSERT OR UPDATE ON account_erasure_deliveries DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION require_delivery_lease_attempt();

COMMIT;

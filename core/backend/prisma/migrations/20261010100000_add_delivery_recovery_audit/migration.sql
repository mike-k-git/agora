BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE delivery_recovery_requests (
    id UUID PRIMARY KEY,
    motion_command_id UUID REFERENCES motion_commands(id) ON DELETE NO ACTION ON UPDATE NO ACTION,
    erasure_event_id UUID REFERENCES account_erasure_deliveries(event_id) ON DELETE NO ACTION ON UPDATE NO ACTION,
    action VARCHAR(32) NOT NULL,
    reason_code VARCHAR(64) NOT NULL,
    actor_uid INTEGER NOT NULL CHECK (actor_uid >= 0),
    actor_gid INTEGER NOT NULL CHECK (actor_gid >= 0),
    previous_status VARCHAR(16) NOT NULL,
    previous_attempt_count INTEGER NOT NULL CHECK (previous_attempt_count >= 0),
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT delivery_recovery_requests_target_check CHECK (
        (motion_command_id IS NOT NULL)::integer + (erasure_event_id IS NOT NULL)::integer = 1
    ),
    CONSTRAINT delivery_recovery_requests_action_check CHECK (
        (action = 'requeue' AND previous_status = 'blocked'
            AND reason_code IN ('configuration_repaired', 'provider_recovered'))
        OR (action = 'replay-erasure' AND erasure_event_id IS NOT NULL
            AND previous_status IN ('delivered', 'duplicate')
            AND reason_code IN ('provider_restore', 'legacy_erasure_repair'))
    )
);

CREATE INDEX delivery_recovery_requests_motion_created_idx ON delivery_recovery_requests(motion_command_id, created_at);
CREATE INDEX delivery_recovery_requests_erasure_created_idx ON delivery_recovery_requests(erasure_event_id, created_at);

CREATE FUNCTION protect_delivery_recovery_requests() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'delivery recovery requests are append-only' USING ERRCODE = '55000';
END $$;

CREATE TRIGGER delivery_recovery_requests_immutable
BEFORE UPDATE OR DELETE ON delivery_recovery_requests
FOR EACH ROW EXECUTE FUNCTION protect_delivery_recovery_requests();

COMMIT;

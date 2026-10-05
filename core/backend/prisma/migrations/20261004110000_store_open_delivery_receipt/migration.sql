BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE motion_commands
    ADD COLUMN provider_tx_hash VARCHAR(255),
    ADD CONSTRAINT motion_commands_receipt_check CHECK (
        provider_tx_hash IS NULL
        OR (type = 'open' AND char_length(provider_tx_hash) = 64 AND provider_tx_hash ~ '^[0-9a-f]{64}$')
    );

-- A verified receipt is retained across operator requeue and cannot be replaced.
-- Existing delivered commands remain receipt-less rather than gaining fake proof.
CREATE FUNCTION protect_motion_delivery_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.provider_tx_hash IS NOT NULL THEN
        IF NEW.provider_tx_hash IS DISTINCT FROM OLD.provider_tx_hash THEN
            RAISE EXCEPTION 'a verified motion delivery receipt is immutable'
                USING ERRCODE = '55000';
        END IF;
    ELSIF NEW.provider_tx_hash IS NOT NULL AND NEW.status <> 'delivered' THEN
        RAISE EXCEPTION 'a first motion delivery receipt requires delivered state'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER motion_commands_fixed_receipt
BEFORE INSERT OR UPDATE ON motion_commands
FOR EACH ROW EXECUTE FUNCTION protect_motion_delivery_receipt();

COMMIT;

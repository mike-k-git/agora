-- #192 / #265 C01: extend receipt storage without changing receipt identity,
-- the write-once trigger, OPEN confirmation fields or any existing row.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '5s';
SET LOCAL transaction_timeout = '60s';

LOCK TABLE motion_commands IN ACCESS EXCLUSIVE MODE;
ALTER TABLE motion_commands
    DROP CONSTRAINT motion_commands_receipt_check,
    ADD CONSTRAINT motion_commands_receipt_check CHECK (
        provider_tx_hash IS NULL
        OR (type IN ('open', 'seal') AND char_length(provider_tx_hash) = 64
            AND provider_tx_hash ~ '^[0-9a-f]{64}$')
    );
COMMIT;

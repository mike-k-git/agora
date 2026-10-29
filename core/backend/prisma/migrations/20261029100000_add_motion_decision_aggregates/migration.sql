-- #276 B01/B04/B05; storage only, no runtime writer or synthetic legacy backfill.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '5s';
SET LOCAL transaction_timeout = '60s';

LOCK TABLE motions, motion_roster_snapshots, motion_commands IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE motion_decision_aggregates (
    motion_id uuid PRIMARY KEY,
    seal_command_id uuid NOT NULL,
    outcome varchar(16) NOT NULL,
    tally_yes text NOT NULL,
    tally_no text NOT NULL,
    quorum_met boolean NOT NULL,
    sealed_root varchar(64) NOT NULL,
    anchored_tx varchar(64) NOT NULL,
    sealed_at text NOT NULL,
    decision_digest varchar(64) NOT NULL,
    signature varchar(130) NOT NULL,
    preimage_version smallint NOT NULL,
    roster_root varchar(64) NOT NULL,
    passing_threshold varchar(6) NOT NULL,
    quorum_basis quorum_basis NOT NULL,
    quorum_threshold varchar(6) NOT NULL,
    leaf_count bigint NOT NULL,
    chain_id integer NOT NULL,
    contract_address varchar(42) NOT NULL,
    writer_address varchar(42) NOT NULL,
    block_tag varchar(9) NOT NULL,
    block_number varchar(66) NOT NULL,
    block_hash varchar(66) NOT NULL,
    block_timestamp varchar(66) NOT NULL,
    verified_at timestamptz(6) NOT NULL,
    CONSTRAINT motion_decision_aggregates_motion_fkey FOREIGN KEY (motion_id) REFERENCES motions(id),
    CONSTRAINT motion_decision_aggregates_snapshot_fkey FOREIGN KEY (motion_id) REFERENCES motion_roster_snapshots(motion_id),
    CONSTRAINT motion_decision_aggregates_seal_fkey FOREIGN KEY (seal_command_id) REFERENCES motion_commands(id),
    CONSTRAINT motion_decision_aggregates_seal_command_key UNIQUE (seal_command_id),
    CONSTRAINT motion_decision_aggregates_outcome_check CHECK (
        (outcome IN ('passed', 'failed') AND quorum_met)
        OR (outcome = 'no_quorum' AND NOT quorum_met)),
    CONSTRAINT motion_decision_aggregates_wire_check CHECK (
        tally_yes ~ '^(0|[1-9][0-9]*)\.[0-9]{4}$'
        AND tally_no ~ '^(0|[1-9][0-9]*)\.[0-9]{4}$'
        AND sealed_root ~ '^[0-9a-f]{64}$' AND anchored_tx ~ '^[0-9a-f]{64}$'
        AND decision_digest ~ '^[0-9a-f]{64}$' AND roster_root ~ '^[0-9a-f]{64}$'
        AND signature ~ '^[0-9a-f]{130}$' AND preimage_version = 1
        AND passing_threshold ~ '^(0\.[0-9]{4}|1\.0000)$' AND passing_threshold <> '0.0000'
        AND quorum_threshold ~ '^(0\.[0-9]{4}|1\.0000)$'
        AND leaf_count BETWEEN 0 AND 9007199254740991
        -- Preserve the unsigned timestamp byte-for-byte, not a normalized SQL date.
        -- Full ISO validation remains the parser's responsibility.
        AND sealed_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?Z$'),
    CONSTRAINT motion_decision_aggregates_chain_check CHECK (
        ((chain_id = 43113 AND block_tag = 'finalized') OR (chain_id = 31337 AND block_tag = 'latest'))
        AND contract_address ~ '^0x[0-9a-f]{40}$' AND contract_address <> '0x0000000000000000000000000000000000000000'
        AND writer_address ~ '^0x[0-9a-f]{40}$' AND writer_address <> '0x0000000000000000000000000000000000000000'
        AND block_hash ~ '^0x[0-9a-f]{64}$'
        AND block_number ~ '^0x(0|[1-9a-f][0-9a-f]*)$'
        AND block_timestamp ~ '^0x(0|[1-9a-f][0-9a-f]*)$'
        AND isfinite(verified_at))
);

CREATE FUNCTION protect_motion_decision_aggregate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'motion decision aggregates are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER motion_decision_aggregates_immutable
BEFORE UPDATE OR DELETE ON motion_decision_aggregates
FOR EACH ROW EXECUTE FUNCTION protect_motion_decision_aggregate();

-- These checks bind retained evidence, not its cryptographic validity. The future
-- capability-aware writer must verify the digest/signer/slots and lifecycle fence.
CREATE FUNCTION bind_motion_decision_aggregate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM motion_commands
        WHERE id = NEW.seal_command_id AND motion_id = NEW.motion_id
          AND type = 'seal' AND provider_tx_hash = NEW.anchored_tx
    ) OR NOT EXISTS (
        SELECT 1 FROM motion_roster_snapshots
        WHERE motion_id = NEW.motion_id AND passing_threshold = NEW.passing_threshold::numeric
          AND quorum_basis = NEW.quorum_basis AND quorum_threshold = NEW.quorum_threshold::numeric
    ) THEN
        RAISE EXCEPTION 'decision aggregate requires matching frozen policy and SEAL receipt' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER motion_decision_aggregates_binding
BEFORE INSERT ON motion_decision_aggregates
FOR EACH ROW EXECUTE FUNCTION bind_motion_decision_aggregate();

CREATE FUNCTION require_motion_terminal_aggregate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM motion_decision_aggregates
        WHERE motion_id = NEW.id AND outcome = CASE NEW.status
            WHEN 'CLOSED_YES' THEN 'passed'
            WHEN 'CLOSED_NO' THEN 'failed'
            WHEN 'CANCELLED_NO_QUORUM' THEN 'no_quorum' END
    ) THEN
        RAISE EXCEPTION 'terminal motion status requires matching decision aggregate' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
-- Deliberately no INSERT guard or check of unchanged legacy terminal rows.
-- No extra transition graph, deferred admission or reverse status lock is added.
CREATE TRIGGER motions_require_terminal_aggregate
BEFORE UPDATE OF status ON motions
FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status
    AND NEW.status IN ('CLOSED_YES', 'CLOSED_NO', 'CANCELLED_NO_QUORUM'))
EXECUTE FUNCTION require_motion_terminal_aggregate();
COMMIT;

-- #168 publication schema. Render with prisma/publication-migration.ts.
-- The generated migration is static SQL; deployment never renders TypeScript.
-- Legacy rows are deliberately not backfilled or reclassified.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '4s';
SET LOCAL transaction_timeout = '60s';
LOCK TABLE motions, motion_status_transitions, notifications, memberships IN ACCESS EXCLUSIVE MODE;
CREATE SCHEMA publication_candidate;

ALTER TABLE motion_status_transitions ADD COLUMN publication_format SMALLINT;
ALTER TABLE motion_status_transitions ADD COLUMN publication_fence UUID;
ALTER TABLE motion_status_transitions ADD CONSTRAINT publication_format_check CHECK (
  (publication_format IS NULL AND publication_fence IS NULL) OR
  (publication_format IS NOT DISTINCT FROM 1 AND publication_fence IS NOT NULL
    AND previous_status IS NOT DISTINCT FROM 'DRAFT'::motion_status
    AND new_status IS NOT DISTINCT FROM 'PUBLISHED'::motion_status)
);
CREATE UNIQUE INDEX publication_transition_once ON motion_status_transitions(motion_id)
  WHERE publication_format = 1;
ALTER TABLE motion_status_transitions ADD CONSTRAINT publication_transition_identity UNIQUE (id, motion_id);

ALTER TABLE notifications ADD COLUMN publication_transition_id BIGINT;
ALTER TABLE notifications ADD COLUMN publication_motion_id UUID;
ALTER TABLE notifications ADD CONSTRAINT publication_notice_pair CHECK (
  (publication_transition_id IS NULL AND publication_motion_id IS NULL) OR
  (publication_transition_id IS NOT NULL AND publication_motion_id IS NOT NULL
    AND recipient_membership_id IS NOT NULL)
);
ALTER TABLE notifications ADD CONSTRAINT publication_notice_same_motion FOREIGN KEY
  (publication_transition_id, publication_motion_id)
  REFERENCES motion_status_transitions(id, motion_id) ON DELETE NO ACTION ON UPDATE NO ACTION;
CREATE UNIQUE INDEX publication_notice_recipient_once
  ON notifications(publication_transition_id, recipient_membership_id)
  WHERE publication_transition_id IS NOT NULL;
CREATE INDEX publication_notice_membership_identity
  ON notifications(recipient_membership_id) WHERE publication_transition_id IS NOT NULL;

-- A retained membership ID is not enough if its account/unit association can be
-- reassigned. Ending a tenure (including D11) or changing its role is unaffected.
CREATE FUNCTION publication_candidate.protect_recipient_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.user_id, NEW.organization_id, NEW.unit_id)
    IS DISTINCT FROM ROW(OLD.id, OLD.user_id, OLD.organization_id, OLD.unit_id)
    AND EXISTS (SELECT 1 FROM notifications WHERE recipient_membership_id = OLD.id
      AND publication_transition_id IS NOT NULL) THEN
    RAISE EXCEPTION 'publication recipient tenure identity is retained' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memberships_publication_recipient_identity
BEFORE UPDATE OF id, user_id, organization_id, unit_id ON memberships
FOR EACH ROW EXECUTE FUNCTION publication_candidate.protect_recipient_identity();

CREATE FUNCTION publication_candidate.recipients(target UUID, at_time TIMESTAMPTZ)
RETURNS TABLE(membership_id UUID) LANGUAGE SQL STABLE AS $$
  -- Rendered from eligibleMotionMemberships, the same rule as roster freeze.
  SELECT eligible.membership_id FROM motions motion
  CROSS JOIN LATERAL (

    WITH active AS (
      SELECT m.id AS membership_id, m.unit_id, m.user_id, m.type
      FROM memberships m
      JOIN users u ON u.id = m.user_id AND u.anonymized_at IS NULL
      JOIN units unit ON unit.id = m.unit_id AND unit.organization_id = m.organization_id
      WHERE m.organization_id = motion.organization_id::uuid
        AND (m.valid_from IS NULL OR m.valid_from <= at_time::timestamptz)
        AND (m.valid_to IS NULL OR m.valid_to > at_time::timestamptz)
    )
    SELECT a.membership_id, a.unit_id, a.user_id FROM active a
    WHERE EXISTS (SELECT 1 FROM active owner WHERE owner.unit_id = a.unit_id AND owner.type = 'OWNER')
      AND ((motion.vote_type::text = 'OWNER_VOTING' AND a.type = 'OWNER')
        OR (motion.vote_type::text = 'TENANT_VOTING' AND
          (a.type = 'TENANT' OR (a.type = 'OWNER' AND NOT EXISTS
            (SELECT 1 FROM active tenant WHERE tenant.unit_id = a.unit_id AND tenant.type = 'TENANT')))))

  ) eligible
  WHERE motion.id = target ORDER BY eligible.membership_id
$$;

CREATE FUNCTION publication_candidate.protect_motion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'DRAFT'::motion_status THEN
      RAISE EXCEPTION 'new motions must start in draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IS DISTINCT FROM 'PUBLISHED'::motion_status THEN
    RAISE EXCEPTION 'draft leaves preparation only through publication' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'PUBLISHED' AND OLD.status IS DISTINCT FROM NEW.status AND OLD.status IS DISTINCT FROM 'DRAFT'::motion_status THEN
    RAISE EXCEPTION 'publication requires a draft' USING ERRCODE = '23514';
  END IF;
  IF OLD.status IN ('PUBLISHED','OPEN','SEAL_IN_PROGRESS','SEAL_FAILED','CLOSED_YES','CLOSED_NO','CANCELLED_NO_QUORUM','CANCELLED_BY_ADMIN')
    OR EXISTS (SELECT 1 FROM motion_status_transitions WHERE motion_id = OLD.id AND previous_status = 'DRAFT' AND new_status = 'PUBLISHED') THEN
    IF NEW.status IS NULL OR NEW.status IN ('DRAFT','IN_PROGRESS') OR
      ROW(NEW.id,NEW.organization_id,NEW.title,NEW.description,NEW.vote_type,NEW.quorum_threshold,
        NEW.passing_threshold,NEW.opens_at,NEW.closes_at,NEW.created_by_user_id,NEW.created_at,
        NEW.clause_id,NEW.proposed_clause,NEW.attachment_id)
      IS DISTINCT FROM
      ROW(OLD.id,OLD.organization_id,OLD.title,OLD.description,OLD.vote_type,OLD.quorum_threshold,
        OLD.passing_threshold,OLD.opens_at,OLD.closes_at,OLD.created_by_user_id,OLD.created_at,
        OLD.clause_id,OLD.proposed_clause,OLD.attachment_id) THEN
      RAISE EXCEPTION 'published motion content is immutable' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER motions_publication_content_guard BEFORE INSERT OR UPDATE ON motions
FOR EACH ROW EXECUTE FUNCTION publication_candidate.protect_motion();

-- Preserve the existing stamp/actor mechanism. Only new publication rows get a
-- format marker. NULL on old rows means unknown fanout, even if time is known.
CREATE OR REPLACE FUNCTION record_motion_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fence UUID;
BEGIN
  IF OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED' THEN
    fence := gen_random_uuid();
    -- Transaction-local construction fence, not an authentication grant. Unlike
    -- persisted transaction numbers, it cannot accidentally match after a dump
    -- restore into a different database's transaction-number space.
    PERFORM set_config('agora.motion_publication_fence', fence::text, true);
  END IF;
  INSERT INTO motion_status_transitions
    (motion_id, previous_status, new_status, actor_user_id, changed_at, publication_format, publication_fence)
  VALUES (NEW.id, OLD.status, NEW.status,
    NULLIF(current_setting('agora.motion_status_actor', true), '')::uuid, NEW.updated_at,
    CASE WHEN OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED' THEN 1 ELSE NULL END,
    fence);
  RETURN NULL;
END $$;

CREATE FUNCTION publication_candidate.validate_notice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.publication_transition_id IS NOT NULL THEN
      RAISE EXCEPTION 'publication notices are retained' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.publication_transition_id IS NOT NULL THEN
      IF (to_jsonb(NEW) - 'read_at') IS DISTINCT FROM (to_jsonb(OLD) - 'read_at') THEN
        RAISE EXCEPTION 'publication notice identity and content are immutable' USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    ELSIF NEW.publication_transition_id IS NOT NULL THEN
      RAISE EXCEPTION 'legacy notices cannot be relinked' USING ERRCODE = '55000';
    END IF;
  END IF;
  IF NEW.publication_transition_id IS NOT NULL THEN
    -- Serialize identity UPDATEs, including after deferred checks have been
    -- forced early. FK key-share alone permits non-key account reassignment.
    PERFORM 1 FROM memberships WHERE id = NEW.recipient_membership_id FOR SHARE;
    IF NEW.type IS DISTINCT FROM 'MOTION_PUBLISHED' OR
      NOT EXISTS (SELECT 1 FROM motion_status_transitions t
        WHERE t.id = NEW.publication_transition_id AND t.motion_id = NEW.publication_motion_id
          AND t.previous_status = 'DRAFT' AND t.new_status = 'PUBLISHED' AND t.publication_format = 1
          AND t.publication_fence = NULLIF(current_setting('agora.motion_publication_fence', true), '')::uuid
          AND NEW.created_at = t.changed_at
          AND NEW.payload = jsonb_build_object('motionId', t.motion_id)
          AND EXISTS (SELECT 1 FROM publication_candidate.recipients(t.motion_id, t.changed_at) r
            WHERE r.membership_id = NEW.recipient_membership_id)) OR
      NOT EXISTS (SELECT 1 FROM memberships membership JOIN motions motion
        ON motion.organization_id = membership.organization_id
        WHERE membership.id = NEW.recipient_membership_id AND motion.id = NEW.publication_motion_id) THEN
      RAISE EXCEPTION 'notice requires its own motion publication and membership' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.type = 'MOTION_PUBLISHED' AND (TG_OP = 'INSERT' OR OLD.type IS DISTINCT FROM NEW.type) THEN
    RAISE EXCEPTION 'new publication notices require evidence' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notifications_publication_guard BEFORE INSERT OR UPDATE OR DELETE ON notifications
FOR EACH ROW EXECUTE FUNCTION publication_candidate.validate_notice();

CREATE FUNCTION publication_candidate.require_complete_publication() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m motions%ROWTYPE;
BEGIN
  IF NEW.previous_status IS DISTINCT FROM 'DRAFT'::motion_status OR NEW.new_status IS DISTINCT FROM 'PUBLISHED'::motion_status THEN
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT m FROM motions WHERE id = NEW.motion_id;
  IF NEW.publication_format IS DISTINCT FROM 1 OR NEW.actor_user_id IS NULL OR
    m.organization_id IS NULL OR m.created_at IS NULL OR m.updated_at IS NULL OR
    m.cancel_reason IS NOT NULL OR m.cancelled_at IS NOT NULL OR m.cancelled_by_user_id IS NOT NULL OR
    m.title IS NULL OR btrim(m.title) = '' OR
    m.description IS NULL OR btrim(m.description) = '' OR m.vote_type IS NULL OR
    m.quorum_threshold IS NULL OR m.quorum_threshold NOT BETWEEN 0 AND 1 OR
    m.passing_threshold IS NULL OR m.passing_threshold <= 0 OR m.passing_threshold > 1 OR
    m.quorum_threshold * 10000 <> trunc(m.quorum_threshold * 10000) OR
    m.passing_threshold * 10000 <> trunc(m.passing_threshold * 10000) OR
    m.opens_at IS NULL OR m.closes_at IS NULL OR NEW.changed_at >= m.opens_at OR
    m.closes_at - m.opens_at < interval '30 minutes' OR
    m.clause_id IS NOT NULL OR m.proposed_clause IS NOT NULL OR m.attachment_id IS NOT NULL THEN
    RAISE EXCEPTION 'publication evidence or stored window is invalid' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    (SELECT membership_id FROM publication_candidate.recipients(m.id, NEW.changed_at)
      EXCEPT SELECT recipient_membership_id FROM notifications WHERE publication_transition_id = NEW.id)
    UNION ALL
    (SELECT recipient_membership_id FROM notifications WHERE publication_transition_id = NEW.id
      EXCEPT SELECT membership_id FROM publication_candidate.recipients(m.id, NEW.changed_at))
  ) THEN
    RAISE EXCEPTION 'publication notice audience is incomplete or unexpected' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER publication_complete_at_commit
AFTER INSERT ON motion_status_transitions DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION publication_candidate.require_complete_publication();
COMMIT;

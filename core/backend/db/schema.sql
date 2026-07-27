BEGIN;

CREATE TYPE motion_status AS ENUM (
  'DRAFT',
  'IN_PROGRESS',
  'PUBLISHED',
  'OPEN',
  'SEAL_IN_PROGRESS',
  'CLOSED_YES',
  'CLOSED_NO',
  'CANCELLED_NO_QUORUM',
  'CANCELLED_BY_ADMIN',
  'SEAL_FAILED'
);

CREATE TYPE vote_type AS ENUM (
  'TENANT_VOTING',
  'OWNER_VOTING'
);

CREATE TYPE clause_status AS ENUM (
  'ACTIVE',
  'SUPERSEDED',
  'REPEALED'
);

CREATE TYPE proposal_status AS ENUM (
  'DRAFT',
  'OPEN',
  'CLOSED',
  'ARCHIVED'
);

CREATE TABLE users (
  id UUID PRIMARY KEY,
  email VARCHAR(255),
  first_name VARCHAR(255),
  last_name VARCHAR(255),
  password_hash VARCHAR(255),
  oauth_provider VARCHAR(255),
  oauth_subject VARCHAR(255),
  totp_secret VARCHAR(255),
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users (id),
  token_hash VARCHAR(255),
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
);

CREATE TABLE organizations (
  id UUID PRIMARY KEY,
  name VARCHAR(255),
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE units (
  id UUID PRIMARY KEY,
  organization_id UUID REFERENCES organizations (id),
  name VARCHAR(255),
  number VARCHAR(255),
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE invites (
  id UUID PRIMARY KEY,
  email VARCHAR(255),
  organization_id UUID REFERENCES organizations (id),
  unit_id UUID REFERENCES units (id)
);

CREATE TABLE organization_admins (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users (id),
  organization_id UUID REFERENCES organizations (id),
  created_at TIMESTAMPTZ
);

CREATE TABLE memberships (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users (id),
  organization_id UUID REFERENCES organizations (id),
  unit_id UUID REFERENCES units (id),
  type VARCHAR(255),
  valid_from TIMESTAMPTZ,
  valid_to TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE notifications (
  id UUID PRIMARY KEY,
  recipient_membership_id UUID REFERENCES memberships (id),
  type VARCHAR(255),
  title VARCHAR(255),
  message TEXT,
  payload JSONB,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
);

CREATE TABLE proposals (
  id UUID PRIMARY KEY,
  organization_id UUID REFERENCES organizations (id),
  submitted_by_membership_id UUID REFERENCES memberships (id),
  title VARCHAR(255),
  description TEXT,
  status proposal_status,
  archive_reason TEXT,
  archived_by_user_id UUID REFERENCES users (id),
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE proposal_reactions (
  id UUID PRIMARY KEY,
  proposal_id UUID REFERENCES proposals (id),
  membership_id UUID REFERENCES memberships (id),
  reaction BOOLEAN,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE attachments (
  id UUID PRIMARY KEY,
  filename VARCHAR(255),
  mime_type VARCHAR(255),
  storage_key VARCHAR(255),
  created_at TIMESTAMPTZ
);

CREATE TABLE motions (
  id UUID PRIMARY KEY,
  organization_id UUID REFERENCES organizations (id),
  title VARCHAR(255),
  description TEXT,
  status motion_status,
  vote_type vote_type,
  quorum_threshold DECIMAL,
  passing_threshold DECIMAL,
  opens_at TIMESTAMPTZ,
  closes_at TIMESTAMPTZ,
  created_by_user_id UUID REFERENCES users (id),
  clause_id UUID,
  proposed_clause TEXT,
  attachment_id UUID REFERENCES attachments (id),
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

CREATE TABLE clauses (
  id UUID PRIMARY KEY,
  organization_id UUID REFERENCES organizations (id),
  clause_number VARCHAR(255),
  title VARCHAR(255),
  content TEXT,
  version INTEGER,
  parent_clause_id UUID REFERENCES clauses (id),
  status clause_status,
  valid_from TIMESTAMPTZ,
  valid_to TIMESTAMPTZ,
  created_by_motion_id UUID REFERENCES motions (id),
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);

ALTER TABLE motions
  ADD FOREIGN KEY (clause_id) REFERENCES clauses (id);

CREATE TABLE super_user (
  id UUID PRIMARY KEY
);

COMMIT;

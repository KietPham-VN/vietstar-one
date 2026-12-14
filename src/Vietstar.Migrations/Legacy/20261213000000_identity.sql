-- Identity and access management. Forward-only; adds tables without touching Phase 03 data.

CREATE TABLE identity_users (
    id UUID PRIMARY KEY,
    -- Normalized: trimmed, lowercase ASCII.
    username TEXT COLLATE "C" NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,63}$'),
    -- Normalized: trimmed, lowercase ASCII.
    email TEXT COLLATE "C" NOT NULL CHECK (
        char_length(email) BETWEEN 3 AND 254 AND email = lower(email)
        AND email ~ '^[!-~]+@[a-z0-9.-]+$'
    ),
    display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 200),
    status TEXT NOT NULL CHECK (status IN ('pending_activation', 'active', 'disabled')),
    password_hash TEXT CHECK (password_hash IS NULL OR password_hash LIKE '$argon2id$%'),
    password_changed_at TIMESTAMPTZ,
    version BIGINT NOT NULL CHECK (version > 0),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CHECK (status <> 'active' OR password_hash IS NOT NULL),
    CHECK ((password_hash IS NULL) = (password_changed_at IS NULL))
);

CREATE UNIQUE INDEX identity_users_username_key ON identity_users (username);
CREATE UNIQUE INDEX identity_users_email_key ON identity_users (email);
CREATE INDEX identity_users_listing ON identity_users (username, id);

-- Synchronized from the source-code catalog by an explicit admin command.
-- A code missing from the source catalog is marked deprecated and never authorizes.
CREATE TABLE identity_permissions (
    code TEXT COLLATE "C" PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
    description TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    deprecated_at TIMESTAMPTZ
);

CREATE TABLE identity_roles (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
    description TEXT NOT NULL CHECK (char_length(description) <= 500),
    -- Server-managed role identity; NULL for administrator-defined roles.
    system_key TEXT UNIQUE CHECK (system_key IN ('administrator')),
    version BIGINT NOT NULL CHECK (version > 0),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    deleted_at TIMESTAMPTZ,
    CHECK (system_key IS NULL OR deleted_at IS NULL)
);

CREATE UNIQUE INDEX identity_roles_name_key ON identity_roles (lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE identity_role_permissions (
    role_id UUID NOT NULL REFERENCES identity_roles (id),
    permission_code TEXT COLLATE "C" NOT NULL REFERENCES identity_permissions (code),
    PRIMARY KEY (role_id, permission_code)
);

CREATE INDEX identity_role_permissions_code ON identity_role_permissions (permission_code);

-- Scope shape shared by role assignments and direct grants.
CREATE TABLE identity_role_assignments (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES identity_users (id),
    role_id UUID NOT NULL REFERENCES identity_roles (id),
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'branch', 'warehouse', 'resource')),
    scope_type TEXT,
    scope_id UUID,
    granted_by UUID REFERENCES identity_users (id),
    granted_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ CHECK (expires_at IS NULL OR expires_at > granted_at),
    revoked_at TIMESTAMPTZ,
    revoked_by UUID REFERENCES identity_users (id),
    CHECK (
        (scope_kind = 'global' AND scope_type IS NULL AND scope_id IS NULL)
        OR (scope_kind IN ('branch', 'warehouse') AND scope_type IS NULL AND scope_id IS NOT NULL)
        OR (scope_kind = 'resource' AND scope_type ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$' AND scope_id IS NOT NULL)
    ),
    CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);

CREATE UNIQUE INDEX identity_role_assignments_live_key
    ON identity_role_assignments (user_id, role_id, scope_kind, COALESCE(scope_type, ''), COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'))
    WHERE revoked_at IS NULL;
CREATE INDEX identity_role_assignments_user ON identity_role_assignments (user_id) WHERE revoked_at IS NULL;
CREATE INDEX identity_role_assignments_role ON identity_role_assignments (role_id) WHERE revoked_at IS NULL;

CREATE TABLE identity_permission_grants (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES identity_users (id),
    permission_code TEXT COLLATE "C" NOT NULL REFERENCES identity_permissions (code),
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'branch', 'warehouse', 'resource')),
    scope_type TEXT,
    scope_id UUID,
    granted_by UUID REFERENCES identity_users (id),
    granted_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ CHECK (expires_at IS NULL OR expires_at > granted_at),
    revoked_at TIMESTAMPTZ,
    revoked_by UUID REFERENCES identity_users (id),
    CHECK (
        (scope_kind = 'global' AND scope_type IS NULL AND scope_id IS NULL)
        OR (scope_kind IN ('branch', 'warehouse') AND scope_type IS NULL AND scope_id IS NOT NULL)
        OR (scope_kind = 'resource' AND scope_type ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$' AND scope_id IS NOT NULL)
    ),
    CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);

CREATE UNIQUE INDEX identity_permission_grants_live_key
    ON identity_permission_grants (user_id, permission_code, scope_kind, COALESCE(scope_type, ''), COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'))
    WHERE revoked_at IS NULL;
CREATE INDEX identity_permission_grants_user ON identity_permission_grants (user_id) WHERE revoked_at IS NULL;

-- Only a SHA-256 digest of each opaque token is stored.
CREATE TABLE identity_sessions (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES identity_users (id),
    token_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    kind TEXT NOT NULL CHECK (kind IN ('browser', 'native')),
    created_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    idle_expires_at TIMESTAMPTZ NOT NULL,
    absolute_expires_at TIMESTAMPTZ NOT NULL CHECK (absolute_expires_at > created_at),
    revoked_at TIMESTAMPTZ,
    revoked_reason TEXT CHECK (revoked_reason IN (
        'logout', 'logout_all', 'revoked_by_user', 'revoked_by_admin', 'password_changed',
        'password_reset', 'account_disabled', 'session_replaced'
    )),
    user_agent TEXT NOT NULL DEFAULT '' CHECK (char_length(user_agent) <= 256),
    client_ip INET,
    CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
    CHECK (idle_expires_at <= absolute_expires_at)
);

CREATE INDEX identity_sessions_user_live ON identity_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX identity_sessions_expiry ON identity_sessions (absolute_expires_at);

CREATE TABLE identity_password_tokens (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES identity_users (id),
    purpose TEXT NOT NULL CHECK (purpose IN ('activation', 'reset')),
    token_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
    consumed_at TIMESTAMPTZ
);

CREATE INDEX identity_password_tokens_user_live ON identity_password_tokens (user_id) WHERE consumed_at IS NULL;
CREATE INDEX identity_password_tokens_expiry ON identity_password_tokens (expires_at);

-- Temporary throttling, separate from account status. Keys are SHA-256 digests
-- of the normalized identifier or client address.
CREATE TABLE identity_auth_throttle (
    bucket TEXT NOT NULL CHECK (bucket IN ('login_account', 'login_source', 'reset_account', 'reset_source')),
    key_hash BYTEA NOT NULL CHECK (octet_length(key_hash) = 32),
    window_started_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL CHECK (attempts >= 0),
    blocked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (bucket, key_hash)
);

CREATE INDEX identity_auth_throttle_updated ON identity_auth_throttle (updated_at);

-- Newest-first paging over the security audit trail.
CREATE INDEX audit_records_recent ON audit_records (occurred_at DESC, id DESC);

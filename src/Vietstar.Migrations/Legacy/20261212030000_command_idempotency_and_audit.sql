CREATE TABLE command_idempotency (
    caller_id UUID NOT NULL,
    command TEXT COLLATE "C" NOT NULL CHECK (command ~ '^[a-zA-Z0-9._:/-]{1,128}$'),
    key_hash BYTEA NOT NULL CHECK (octet_length(key_hash) = 32),
    fingerprint BYTEA NOT NULL CHECK (octet_length(fingerprint) = 32),
    response JSONB NOT NULL,
    completed_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > completed_at),
    PRIMARY KEY (caller_id, command, key_hash)
);

CREATE INDEX command_idempotency_expiration
    ON command_idempotency (expires_at, caller_id, command, key_hash);

CREATE TABLE audit_records (
    id UUID PRIMARY KEY,
    request_id UUID NOT NULL,
    correlation_id UUID NOT NULL,
    causation_id UUID,
    actor_id UUID,
    action TEXT NOT NULL CHECK (action COLLATE "C" ~ '^[a-zA-Z0-9._:/-]{1,128}$'),
    resource_type TEXT NOT NULL CHECK (resource_type COLLATE "C" ~ '^[a-zA-Z0-9._:/-]{1,128}$'),
    resource_id UUID NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX audit_records_resource_history
    ON audit_records (resource_type, resource_id, occurred_at DESC, id DESC);

CREATE INDEX audit_records_request_history
    ON audit_records (request_id, occurred_at, id);

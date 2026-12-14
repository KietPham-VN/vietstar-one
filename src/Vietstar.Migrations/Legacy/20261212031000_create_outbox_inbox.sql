CREATE TABLE outbox_events (
    event_id UUID PRIMARY KEY,
    aggregate_id UUID NOT NULL,
    aggregate_type TEXT NOT NULL CHECK (aggregate_type ~ '^[A-Za-z0-9._-]{1,128}$'),
    aggregate_version BIGINT NOT NULL CHECK (aggregate_version > 0),
    event_type TEXT NOT NULL CHECK (event_type ~ '^[A-Za-z0-9._-]{1,128}$'),
    schema_version INTEGER NOT NULL CHECK (schema_version BETWEEN 1 AND 65535),
    payload JSONB NOT NULL,
    correlation_id UUID NOT NULL,
    causation_id UUID,
    created_at TIMESTAMPTZ NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'processing', 'completed', 'dead')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    lease_owner UUID,
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ,
    processed_at TIMESTAMPTZ,
    last_failure TEXT CHECK (
        last_failure IN ('handler_retryable', 'handler_permanent', 'database_error', 'lease_expired')
    ),
    CHECK (
        (state = 'processing' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (state <> 'processing' AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK ((state IN ('completed', 'dead')) = (processed_at IS NOT NULL)),
    CHECK (state <> 'dead' OR last_failure IS NOT NULL)
);

CREATE INDEX outbox_pending_idx
    ON outbox_events (event_type, schema_version, next_attempt_at, event_id) WHERE state = 'pending';
CREATE INDEX outbox_expired_leases_idx
    ON outbox_events (event_type, schema_version, lease_expires_at, event_id) WHERE state = 'processing';
CREATE INDEX outbox_unfinished_aggregate_idx
    ON outbox_events (aggregate_type, aggregate_id, aggregate_version, event_id) WHERE state <> 'completed';

CREATE TABLE consumer_inbox (
    consumer_name TEXT NOT NULL CHECK (char_length(btrim(consumer_name)) BETWEEN 1 AND 200),
    event_id UUID NOT NULL REFERENCES outbox_events (event_id),
    processed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (consumer_name, event_id)
);

CREATE INDEX consumer_inbox_event_idx ON consumer_inbox (event_id);

-- Phase 05.2: operator recovery, retention and a shared subscriber registry (ADR 0006).

-- `skipped` is a terminal state an operator sets on a dead event, with an audit
-- record and a reason, so it stops blocking its aggregate's later events.
ALTER TABLE outbox_events DROP CONSTRAINT outbox_events_state_check;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_state_check
    CHECK (state IN ('pending', 'processing', 'completed', 'dead', 'skipped'));
ALTER TABLE outbox_events DROP CONSTRAINT outbox_events_check1;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_processed_check
    CHECK ((state IN ('completed', 'dead', 'skipped')) = (processed_at IS NOT NULL));
ALTER TABLE outbox_events
    ADD COLUMN replay_count INTEGER NOT NULL DEFAULT 0 CHECK (replay_count >= 0),
    ADD COLUMN recovery_reason TEXT
        CHECK (recovery_reason IS NULL OR char_length(btrim(recovery_reason)) BETWEEN 1 AND 500);

DROP INDEX outbox_unfinished_aggregate_idx;
CREATE INDEX outbox_unfinished_aggregate_idx
    ON outbox_events (aggregate_type, aggregate_id, aggregate_version, event_id)
    WHERE state NOT IN ('completed', 'skipped');

-- Retention scans: finished events by age, and events no attempt ever claimed.
CREATE INDEX outbox_finished_retention_idx
    ON outbox_events (processed_at, event_id) WHERE state IN ('completed', 'skipped');
CREATE INDEX outbox_unattempted_retention_idx
    ON outbox_events (created_at, event_id) WHERE state = 'pending' AND attempt_count = 0;

-- The one subscriber registry every worker replica must run. A worker whose
-- registry differs claims, acknowledges and reconciles nothing, so a stale or
-- misdeployed replica cannot complete events other subscribers never received.
-- Routes are stored sorted by (consumer, event type, schema version).
CREATE TABLE outbox_registry (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    generation BIGINT NOT NULL DEFAULT 1 CHECK (generation > 0),
    consumers TEXT[] NOT NULL,
    event_types TEXT[] NOT NULL,
    schema_versions INTEGER[] NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK (
        cardinality(consumers) = cardinality(event_types)
        AND cardinality(event_types) = cardinality(schema_versions)
    )
);

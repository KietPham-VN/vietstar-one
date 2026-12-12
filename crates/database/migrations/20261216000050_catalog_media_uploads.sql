-- Phase 05.2: upload intents for catalog photographs (ADR 0005).
--
-- An upload records its intent before it writes any object and the AddImage
-- transaction consumes it, so the orphan sweep can tell an upload in progress
-- from an abandoned one by database state rather than by comparing object
-- storage timestamps with the server clock.
CREATE TABLE catalog_media_uploads (
    image_id UUID PRIMARY KEY,
    product_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX catalog_media_uploads_created_idx ON catalog_media_uploads (created_at);

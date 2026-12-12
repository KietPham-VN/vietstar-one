-- Public equipment catalog. Forward-only; adds tables without touching earlier data.

CREATE TABLE catalog_products (
    id UUID PRIMARY KEY,
    -- Lowercase ASCII words joined by single hyphens; used in public URLs.
    slug TEXT COLLATE "C" NOT NULL CHECK (
        char_length(slug) BETWEEN 3 AND 120 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    ),
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200 AND name = btrim(name)),
    brand TEXT NOT NULL CHECK (char_length(brand) <= 100 AND brand = btrim(brand)),
    model TEXT NOT NULL CHECK (char_length(model) <= 100 AND model = btrim(model)),
    category TEXT NOT NULL CHECK (category IN (
        'espresso_machine', 'grinder', 'brewer', 'water_treatment', 'accessory', 'spare_part'
    )),
    condition TEXT NOT NULL CHECK (condition IN ('new', 'refurbished', 'used')),
    summary TEXT NOT NULL CHECK (char_length(summary) <= 300),
    -- Plain text; paragraphs are separated by blank lines. Never rendered as HTML.
    description TEXT NOT NULL CHECK (char_length(description) <= 10000),
    -- Array of {"label": text, "value": text} pairs, validated by the application.
    specifications JSONB NOT NULL CHECK (
        jsonb_typeof(specifications) = 'array' AND jsonb_array_length(specifications) <= 40
    ),
    -- Whole Vietnamese dong; NULL means "contact for a quote".
    price_vnd BIGINT CHECK (price_vnd BETWEEN 0 AND 1000000000000),
    status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
    published_at TIMESTAMPTZ,
    version BIGINT NOT NULL CHECK (version > 0),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    created_by UUID NOT NULL REFERENCES identity_users (id),
    updated_by UUID NOT NULL REFERENCES identity_users (id),
    CHECK (status <> 'published' OR published_at IS NOT NULL)
);

CREATE UNIQUE INDEX catalog_products_slug_key ON catalog_products (slug);
CREATE INDEX catalog_products_public_listing
    ON catalog_products (published_at DESC, id DESC) WHERE status = 'published';
CREATE INDEX catalog_products_staff_listing ON catalog_products (updated_at DESC, id DESC);

-- Each image is stored in object storage as two re-encoded JPEG variants;
-- the uploaded original is never kept, so camera metadata is discarded.
CREATE TABLE catalog_product_images (
    id UUID PRIMARY KEY,
    product_id UUID NOT NULL REFERENCES catalog_products (id),
    -- Zero is the cover image. Unique per product, checked at commit so a
    -- reorder can move positions inside one transaction.
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 99),
    alt_text TEXT NOT NULL CHECK (char_length(alt_text) <= 200 AND alt_text = btrim(alt_text)),
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    -- Size and SHA-256 of the uploaded bytes, for support and duplicate checks.
    source_bytes INTEGER NOT NULL CHECK (source_bytes > 0),
    source_sha256 BYTEA NOT NULL CHECK (octet_length(source_sha256) = 32),
    display_key TEXT COLLATE "C" NOT NULL UNIQUE,
    thumbnail_key TEXT COLLATE "C" NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL,
    created_by UUID NOT NULL REFERENCES identity_users (id),
    CONSTRAINT catalog_product_images_position_key
        UNIQUE (product_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- Business contact details shown on the public website. One row at most.
CREATE TABLE catalog_site_settings (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    company_name TEXT NOT NULL CHECK (char_length(company_name) <= 200),
    phone TEXT NOT NULL CHECK (char_length(phone) <= 40),
    email TEXT NOT NULL CHECK (char_length(email) <= 254),
    address TEXT NOT NULL CHECK (char_length(address) <= 500),
    business_hours TEXT NOT NULL CHECK (char_length(business_hours) <= 200),
    map_url TEXT NOT NULL CHECK (char_length(map_url) <= 500 AND (map_url = '' OR map_url LIKE 'https://%')),
    version BIGINT NOT NULL CHECK (version > 0),
    updated_at TIMESTAMPTZ NOT NULL,
    updated_by UUID NOT NULL REFERENCES identity_users (id)
);

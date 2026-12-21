-- EXPLAIN (ANALYZE, BUFFERS) of the statements the performance audit names (PERF-023 to PERF-026), on the database
-- scripts/perf/scale-seed.sql filled. With -v candidates=1 it first creates the indexes the audit proposes, to
-- measure them; that is for the disposable database only, a real index is an EF migration.
--
--   psql -X -v ON_ERROR_STOP=1 -f scripts/perf/scale-explain.sql
\set ON_ERROR_STOP on
\pset pager off
\set branch '''00000000-0000-7000-8000-0000000000b1'''
\if :{?candidates}
  CREATE INDEX IF NOT EXISTS m3_orders_unpaid ON operations_orders (branch_id, number) WHERE payment_status = 'unpaid';
  CREATE INDEX IF NOT EXISTS m3_lines_unserved ON operations_order_lines (branch_id, order_id) WHERE status <> 'served';
  CREATE INDEX IF NOT EXISTS m3_audit_identity ON audit_records (occurred_at DESC, id DESC) WHERE resource_type LIKE 'identity.%';
  CREATE INDEX IF NOT EXISTS m3_products_version ON catalog_products (version);
  VACUUM (ANALYZE) operations_orders, operations_order_lines, audit_records, catalog_products;
\endif

\echo '== PERF-023 catalog revision'
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*), COALESCE(sum(version), 0)::bigint, (SELECT COALESCE(max(version), 0) FROM catalog_site_settings) FROM catalog_products;

\echo '== PERF-024 active orders (the board)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT o.* FROM operations_orders o
WHERE o.branch_id = :branch AND (o.payment_status = 'unpaid'
      OR EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id AND l.status <> 'served'))
ORDER BY o.number LIMIT 200;

\echo '== PERF-024 active orders written as a union of the two conditions'
EXPLAIN (ANALYZE, BUFFERS)
SELECT o.* FROM operations_orders o
WHERE o.id IN (SELECT u.id FROM operations_orders u WHERE u.branch_id = :branch AND u.payment_status = 'unpaid'
               UNION SELECT l.order_id FROM operations_order_lines l WHERE l.branch_id = :branch AND l.status <> 'served')
ORDER BY o.number LIMIT 200;

\echo '== PERF-024 daily report: paid but not served'
EXPLAIN (ANALYZE, BUFFERS)
SELECT l.id, l.order_id, o.number, l.item_name, l.variant_name, l.quantity, l.amount, l.status
FROM operations_order_lines l JOIN operations_orders o ON o.id = l.order_id
WHERE l.branch_id = :branch AND l.status <> 'served' AND o.payment_status = 'paid' ORDER BY o.number, l.line_no;

\echo '== PERF-024 daily report: served but unpaid'
EXPLAIN (ANALYZE, BUFFERS)
SELECT l.id, l.order_id, o.number, l.item_name, l.variant_name, l.quantity, l.amount, l.status
FROM operations_order_lines l JOIN operations_orders o ON o.id = l.order_id
WHERE l.branch_id = :branch AND l.status = 'served' AND o.payment_status = 'unpaid' ORDER BY o.number, l.line_no;

-- The identity audit list without its name lookups (they run for the page's rows only).
PREPARE audit(uuid, timestamptz, uuid, int) AS
SELECT a.id, a.action, a.resource_type, a.resource_id, a.actor_id, a.occurred_at, u.display_name
FROM audit_records a LEFT JOIN identity_users u ON u.id = a.actor_id
WHERE a.resource_type LIKE 'identity.%'
  AND ($1::uuid IS NULL OR a.resource_id = $1)
  AND ($2::timestamptz IS NULL OR (a.occurred_at, a.id) < ($2, $3))
ORDER BY a.occurred_at DESC, a.id DESC LIMIT $4;

SET plan_cache_mode = force_custom_plan;
\echo '== PERF-025 identity audit, first page'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE audit(NULL, NULL, NULL, 26);
\echo '== PERF-025 identity audit, a page far back'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE audit(NULL, now() - interval '60 days', '00000000-0000-0000-0000-000000000000', 26);
\echo '== PERF-025 identity audit, one resource with five old records'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
SET plan_cache_mode = force_generic_plan;
\echo '== PERF-025 and PERF-026 identity audit, one resource, generic plan'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);

PREPARE listing(text, text, text, text[], text, timestamptz, uuid, int) AS
SELECT p.id, p.slug, p.name, p.brand, p.model, p.category, p.condition, p.summary,
       p.price_vnd, p.status, p.published_at, p.version, p.updated_at,
       (SELECT count(*) FROM catalog_product_images i WHERE i.product_id = p.id) AS image_count,
       c.id AS cover_id, c.alt_text AS cover_alt, c.width AS cover_width, c.height AS cover_height
FROM catalog_products p
LEFT JOIN LATERAL (SELECT id, alt_text, width, height FROM catalog_product_images
    WHERE product_id = p.id ORDER BY position LIMIT 1) c ON TRUE
WHERE ($1::text IS NULL OR p.status = $1)
  AND ($2::text IS NULL OR p.category = $2)
  AND ($3::text IS NULL OR p.condition = $3)
  AND $4::text[] IS NULL AND $5::text IS NULL
  AND ($6::timestamptz IS NULL OR (p.published_at, p.id) < ($6, $7)) ORDER BY p.published_at DESC, p.id DESC LIMIT $8;

SET plan_cache_mode = force_custom_plan;
\echo '== PERF-026 public list, first page, custom plan'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
\echo '== PERF-026 public list, a page far back, custom plan'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE listing('published', NULL, NULL, NULL, NULL, now() - interval '30 days', '00000000-0000-0000-0000-000000000000', 25);
SET plan_cache_mode = force_generic_plan;
\echo '== PERF-026 public list, first page, generic plan'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
\echo '== PERF-026 public list, a page far back, generic plan'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE listing('published', NULL, NULL, NULL, NULL, now() - interval '30 days', '00000000-0000-0000-0000-000000000000', 25);
-- What the server does by itself (plan_cache_mode = auto): after five executions it may switch to the generic plan,
-- if that plan's estimated cost is not above the custom plans' average.
RESET plan_cache_mode;
DEALLOCATE audit;
DEALLOCATE listing;
\o /dev/null
PREPARE audit(uuid, timestamptz, uuid, int) AS
SELECT a.id, a.action, a.resource_type, a.resource_id, a.actor_id, a.occurred_at, u.display_name
FROM audit_records a LEFT JOIN identity_users u ON u.id = a.actor_id
WHERE a.resource_type LIKE 'identity.%'
  AND ($1::uuid IS NULL OR a.resource_id = $1)
  AND ($2::timestamptz IS NULL OR (a.occurred_at, a.id) < ($2, $3))
ORDER BY a.occurred_at DESC, a.id DESC LIMIT $4;
PREPARE listing(text, text, text, text[], text, timestamptz, uuid, int) AS
SELECT p.id, p.slug, p.name, p.brand, p.model, p.category, p.condition, p.summary,
       p.price_vnd, p.status, p.published_at, p.version, p.updated_at,
       (SELECT count(*) FROM catalog_product_images i WHERE i.product_id = p.id) AS image_count,
       c.id AS cover_id, c.alt_text AS cover_alt, c.width AS cover_width, c.height AS cover_height
FROM catalog_products p
LEFT JOIN LATERAL (SELECT id, alt_text, width, height FROM catalog_product_images
    WHERE product_id = p.id ORDER BY position LIMIT 1) c ON TRUE
WHERE ($1::text IS NULL OR p.status = $1)
  AND ($2::text IS NULL OR p.category = $2)
  AND ($3::text IS NULL OR p.condition = $3)
  AND $4::text[] IS NULL AND $5::text IS NULL
  AND ($6::timestamptz IS NULL OR (p.published_at, p.id) < ($6, $7)) ORDER BY p.published_at DESC, p.id DESC LIMIT $8;
EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);
\o
\echo '== PERF-026 identity audit, one resource, seventh execution in auto mode'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE audit('00000000-0000-7000-8000-00000000eeee', NULL, NULL, 26);
\echo '== PERF-026 public list, first page, seventh execution in auto mode'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE listing('published', NULL, NULL, NULL, NULL, NULL, NULL, 25);

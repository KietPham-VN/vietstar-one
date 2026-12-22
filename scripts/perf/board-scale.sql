-- The POS order board at scale (PERF-024, phase 2 batch B11): the statement before the change (one predicate with
-- OR) against the one the application runs now (a union over two partial indexes), on synthetic orders.
-- For a disposable, migrated PostgreSQL only: it empties the order tables it fills.
--
--   psql -X -v ON_ERROR_STOP=1 -v orders=100000 -v branches=4 -f scripts/perf/board-scale.sql
--
-- orders    orders in all, spread evenly over the branches (default 100000)
-- branches  branches (default 4)
-- stale     one old order in this many was never paid, and one in stale + 2 keeps an unserved line (default 5003;
--           a small value such as 3 makes a third of the history active)
--
-- It prints EXPLAIN (ANALYZE, BUFFERS) of each form for the first branch (second execution), the time to build the
-- two indexes, their size, the time of a burst of writes with and without them, and fails when the two forms list
-- different orders for any branch.
\set ON_ERROR_STOP on
\pset pager off
\if :{?orders} \else \set orders 100000 \endif
\if :{?branches} \else \set branches 4 \endif
\if :{?stale} \else \set stale 5003 \endif
\set staff '''00000000-0000-7000-8000-0000000000a1'''
\set variant '''00000000-0000-7000-8000-0000000000c1'''
\set first '''00000000-0000-7000-8000-000000000001'''

SET session_replication_role = replica; -- synthetic rows: no users, variants or recipes behind them
TRUNCATE operations_order_line_modifiers, operations_order_lines, operations_orders, operations_order_counters,
         operations_shifts, operations_branches CASCADE;

INSERT INTO operations_branches (id, code, name, address, time_zone, status, last_order_number, version, created_at, updated_at)
SELECT ('00000000-0000-7000-8000-' || lpad(b::text, 12, '0'))::uuid, 'B' || b, 'Chi nhánh đo ' || b, '1 Lê Lợi, Quận 1',
       'Asia/Ho_Chi_Minh', 'active', :orders / :branches, 1, now(), now()
FROM generate_series(1, :branches) b;
INSERT INTO operations_shifts (id, branch_id, status, business_date, opened_at, opened_by, opening_cash, version)
SELECT gen_random_uuid(), id, 'open', current_date, now(), :staff, 0, 1 FROM operations_branches;

-- Per branch: 400 orders a business day, oldest first. The newest 40 are the open ones: 10 served but unpaid, 10 paid
-- but not served, 20 neither (active for both reasons). Among the older ones a few were never paid.
INSERT INTO operations_orders (id, branch_id, number, business_date, ticket, service_mode, label, payment_status, total,
                               shift_id, created_by, created_at, updated_at, version)
SELECT gen_random_uuid(), s.branch_id, g, current_date - ((n.per_branch - g) / 400)::int, 1 + (g - 1) % 400, 'takeaway', NULL,
       CASE WHEN g > n.per_branch - 40 AND NOT (g > n.per_branch - 30 AND g <= n.per_branch - 20) THEN 'unpaid'
            WHEN g % :stale = 0 THEN 'unpaid' ELSE 'paid' END, 58000,
       s.id, :staff, now() - (n.per_branch - g) * interval '3 minutes', now() - (n.per_branch - g) * interval '3 minutes', 3
FROM operations_shifts s CROSS JOIN (SELECT :orders / :branches AS per_branch) n CROSS JOIN generate_series(1, n.per_branch) g;

INSERT INTO operations_order_lines (id, order_id, branch_id, line_no, variant_id, item_name, variant_name, unit_price,
                                    quantity, amount, status, created_at, created_by, served_at, served_by,
                                    served_business_date, version)
SELECT gen_random_uuid(), o.id, o.branch_id, n, :variant, 'Cà phê sữa đá', 'M', 29000, 1, 29000, s.status, o.created_at, :staff,
       CASE WHEN s.status = 'served' THEN o.created_at + interval '4 minutes' END,
       CASE WHEN s.status = 'served' THEN :staff::uuid END,
       CASE WHEN s.status = 'served' THEN o.business_date END, 4
FROM operations_orders o
CROSS JOIN (SELECT :orders / :branches AS per_branch) p
CROSS JOIN generate_series(1, 2) n
CROSS JOIN LATERAL (SELECT CASE WHEN o.number > p.per_branch - 30 THEN (ARRAY['created', 'preparing', 'prepared'])[1 + (o.number % 3)::int]
                                WHEN o.number % (:stale + 2) = 0 AND n = 2 THEN 'prepared'
                                ELSE 'served' END AS status) s;
RESET session_replication_role;
VACUUM (ANALYZE) operations_orders, operations_order_lines;

SELECT count(*) AS orders, count(*) FILTER (WHERE payment_status = 'unpaid') AS unpaid,
       (SELECT count(*) FROM operations_order_lines WHERE status <> 'served') AS unserved_lines,
       (SELECT count(DISTINCT branch_id) FROM operations_orders) AS branches
FROM operations_orders;

-- The statement before the change, and the three ways to write the union. board_union is the application's own
-- statement (ListActiveOrdersHandler.Active, as EF Core writes it).
PREPARE board_or(uuid) AS
SELECT o.id FROM operations_orders o
WHERE o.branch_id = $1 AND (o.payment_status = 'unpaid'
      OR EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id AND l.status <> 'served'))
ORDER BY o.number LIMIT 200;
PREPARE board_union(uuid) AS
SELECT o.id FROM operations_orders AS o
WHERE o.branch_id = $1 AND o.id IN (
    SELECT o0.id FROM operations_orders AS o0 WHERE o0.branch_id = $1 AND o0.payment_status = 'unpaid'
    UNION
    SELECT o1.order_id AS id FROM operations_order_lines AS o1 WHERE o1.branch_id = $1 AND o1.status <> 'served')
ORDER BY o.number LIMIT 200;
PREPARE board_union_all(uuid) AS
SELECT o.id FROM operations_orders AS o
WHERE o.branch_id = $1 AND o.id IN (
    SELECT o0.id FROM operations_orders AS o0 WHERE o0.branch_id = $1 AND o0.payment_status = 'unpaid'
    UNION ALL
    SELECT o1.order_id AS id FROM operations_order_lines AS o1 WHERE o1.branch_id = $1 AND o1.status <> 'served')
ORDER BY o.number LIMIT 200;
SET plan_cache_mode = force_custom_plan;

\echo '== without the partial indexes: one predicate (the statement before the change)'
DROP INDEX IF EXISTS operations_orders_unpaid, operations_order_lines_unserved;
\o /dev/null
EXECUTE board_or(:first);
\o
EXPLAIN (ANALYZE, BUFFERS) EXECUTE board_or(:first);

\echo '== without the partial indexes: a burst of writes (20,000 orders taken, served and paid)'
\timing on
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO operations_orders (id, branch_id, number, business_date, ticket, service_mode, payment_status, total, shift_id, created_by, created_at, updated_at, version)
SELECT gen_random_uuid(), s.branch_id, 10000000 + g, current_date + 1, g, 'takeaway', 'unpaid', 29000, s.id, :staff, now(), now(), 1
FROM operations_shifts s CROSS JOIN generate_series(1, 20000 / :branches) g;
INSERT INTO operations_order_lines (id, order_id, branch_id, line_no, variant_id, item_name, variant_name, unit_price, quantity, amount, status, created_at, created_by, version)
SELECT gen_random_uuid(), o.id, o.branch_id, n, :variant, 'Cà phê sữa đá', 'M', 29000, 1, 29000, 'created', now(), :staff, 1
FROM operations_orders o CROSS JOIN generate_series(1, 2) n WHERE o.number > 10000000;
UPDATE operations_order_lines l SET status = 'served', served_at = now(), served_by = :staff, served_business_date = current_date
FROM operations_orders o WHERE o.id = l.order_id AND o.number > 10000000;
UPDATE operations_orders SET payment_status = 'paid' WHERE number > 10000000;
ROLLBACK;
\timing off

\echo '== building the two partial indexes'
\timing on
CREATE INDEX operations_orders_unpaid ON operations_orders (branch_id, number) WHERE (payment_status = 'unpaid'::text);
CREATE INDEX operations_order_lines_unserved ON operations_order_lines (branch_id, order_id) WHERE (status <> 'served'::text);
\timing off
VACUUM (ANALYZE) operations_orders, operations_order_lines;
SELECT c.relname AS index, pg_size_pretty(pg_relation_size(c.oid)) AS size, pg_size_pretty(pg_relation_size(i.indrelid)) AS table_size
FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE c.relname IN ('operations_orders_unpaid', 'operations_order_lines_unserved') ORDER BY 1;

\echo '== with the partial indexes: the same burst of writes'
\timing on
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO operations_orders (id, branch_id, number, business_date, ticket, service_mode, payment_status, total, shift_id, created_by, created_at, updated_at, version)
SELECT gen_random_uuid(), s.branch_id, 10000000 + g, current_date + 1, g, 'takeaway', 'unpaid', 29000, s.id, :staff, now(), now(), 1
FROM operations_shifts s CROSS JOIN generate_series(1, 20000 / :branches) g;
INSERT INTO operations_order_lines (id, order_id, branch_id, line_no, variant_id, item_name, variant_name, unit_price, quantity, amount, status, created_at, created_by, version)
SELECT gen_random_uuid(), o.id, o.branch_id, n, :variant, 'Cà phê sữa đá', 'M', 29000, 1, 29000, 'created', now(), :staff, 1
FROM operations_orders o CROSS JOIN generate_series(1, 2) n WHERE o.number > 10000000;
UPDATE operations_order_lines l SET status = 'served', served_at = now(), served_by = :staff, served_business_date = current_date
FROM operations_orders o WHERE o.id = l.order_id AND o.number > 10000000;
UPDATE operations_orders SET payment_status = 'paid' WHERE number > 10000000;
ROLLBACK;
\timing off
VACUUM (ANALYZE) operations_orders, operations_order_lines;

\o /dev/null
EXECUTE board_or(:first);
EXECUTE board_union(:first);
EXECUTE board_union_all(:first);
\o
\echo '== with the partial indexes: one predicate'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE board_or(:first);
\echo '== with the partial indexes: UNION (what the application runs)'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE board_union(:first);
\echo '== with the partial indexes: UNION ALL'
EXPLAIN (ANALYZE, BUFFERS) EXECUTE board_union_all(:first);

\echo '== the forms list the same orders in the same order, for every branch'
SELECT count(*) AS branches_compared,
       count(*) FILTER (WHERE a.ids IS DISTINCT FROM b.ids OR a.ids IS DISTINCT FROM c.ids) AS branches_that_differ,
       sum(cardinality(a.ids)) AS orders_listed
FROM operations_branches br
CROSS JOIN LATERAL (SELECT array_agg(x.id ORDER BY x.number) AS ids FROM (
    SELECT o.id, o.number FROM operations_orders o
    WHERE o.branch_id = br.id AND (o.payment_status = 'unpaid'
          OR EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id AND l.status <> 'served'))
    ORDER BY o.number LIMIT 200) x) a
CROSS JOIN LATERAL (SELECT array_agg(x.id ORDER BY x.number) AS ids FROM (
    SELECT o.id, o.number FROM operations_orders o
    WHERE o.branch_id = br.id AND o.id IN (
        SELECT o0.id FROM operations_orders o0 WHERE o0.branch_id = br.id AND o0.payment_status = 'unpaid'
        UNION SELECT o1.order_id FROM operations_order_lines o1 WHERE o1.branch_id = br.id AND o1.status <> 'served')
    ORDER BY o.number LIMIT 200) x) b
CROSS JOIN LATERAL (SELECT array_agg(x.id ORDER BY x.number) AS ids FROM (
    SELECT o.id, o.number FROM operations_orders o
    WHERE o.branch_id = br.id AND o.id IN (
        SELECT o0.id FROM operations_orders o0 WHERE o0.branch_id = br.id AND o0.payment_status = 'unpaid'
        UNION ALL SELECT o1.order_id FROM operations_order_lines o1 WHERE o1.branch_id = br.id AND o1.status <> 'served')
    ORDER BY o.number LIMIT 200) x) c
\gset
\echo :branches_compared branches compared, :branches_that_differ differ, :orders_listed orders listed
SELECT :branches_that_differ = 0 AS same \gset
\if :same \else
  DO $$ BEGIN RAISE EXCEPTION 'the forms list different orders'; END $$;
\endif

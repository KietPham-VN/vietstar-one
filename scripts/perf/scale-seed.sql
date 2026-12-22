-- Fills a DISPOSABLE, migrated database with the volumes of measurement batch M3 (docs/plans/
-- application-performance-quick-wins.md): 100,000 products, 100,000 orders of one branch with two lines each, and
-- 2,000,000 audit records of which 1 % are identity records. Never run it against a database anyone uses: it
-- switches foreign-key checks off for its session and writes rows no command would write.
--
--   psql -X -v ON_ERROR_STOP=1 -f scripts/perf/scale-seed.sql      (as the database owner, on a throwaway instance)
\set ON_ERROR_STOP on
\set branch '''00000000-0000-7000-8000-0000000000b1'''
\set shift  '''00000000-0000-7000-8000-0000000000c1'''
\set staff  '''00000000-0000-7000-8000-0000000000a1'''

SELECT count(*) = 0 AS empty FROM catalog_products \gset
\if :empty
\else
  \echo 'catalog_products is not empty: this is not a fresh disposable database'
  \quit
\endif

-- Only the measured tables are filled, so the rows they point at (users, menu variants) are absent.
SET session_replication_role = replica;

INSERT INTO catalog_products (id, slug, name, brand, model, category, condition, summary, description, specifications,
                              price_vnd, status, published_at, version, created_at, updated_at, created_by, updated_by)
SELECT gen_random_uuid(), 'san-pham-' || g, 'Máy pha cà phê ' || g, 'Hãng ' || (g % 50), 'M' || g,
       (ARRAY['espresso_machine', 'grinder', 'brewer', 'water_treatment'])[1 + g % 4],
       (ARRAY['new', 'refurbished', 'used'])[1 + g % 3],
       'Tóm tắt sản phẩm số ' || g, repeat('Mô tả chi tiết của sản phẩm. ', 40),
       (SELECT jsonb_agg(jsonb_build_object('label', 'Thông số ' || s, 'value', 'Giá trị ' || s)) FROM generate_series(1, 8) s),
       1000000 + g,
       CASE WHEN g % 10 < 6 THEN 'published' WHEN g % 10 < 9 THEN 'draft' ELSE 'archived' END,
       CASE WHEN g % 10 < 6 THEN now() - g * interval '1 minute' END,
       1 + g % 5, now() - g * interval '1 minute', now() - g * interval '50 seconds', :staff, :staff
FROM generate_series(1, 100000) g;

INSERT INTO operations_branches (id, code, name, address, time_zone, status, last_order_number, version, created_at, updated_at)
VALUES (:branch, 'M3', 'Chi nhánh đo', '1 Lê Lợi, Quận 1', 'Asia/Ho_Chi_Minh', 'active', 100000, 1, now(), now());
INSERT INTO operations_shifts (id, branch_id, status, business_date, opened_at, opened_by, opening_cash, version)
VALUES (:shift, :branch, 'open', current_date, now(), :staff, 0, 1);

-- 250 business days of 400 orders. The newest are the open ones: 99,951 to 99,960 served but unpaid, 99,961 to
-- 99,970 paid but not served, 99,971 to 100,000 neither.
INSERT INTO operations_orders (id, branch_id, number, business_date, ticket, service_mode, label, payment_status, total,
                               shift_id, created_by, created_at, updated_at, version)
SELECT gen_random_uuid(), :branch, g, current_date - 250 + ((g - 1) / 400), 1 + (g - 1) % 400, 'takeaway', NULL,
       CASE WHEN g BETWEEN 99951 AND 99960 OR g > 99970 THEN 'unpaid' ELSE 'paid' END, 58000,
       :shift, :staff, now() - (100000 - g) * interval '3 minutes', now() - (100000 - g) * interval '3 minutes', 3
FROM generate_series(1, 100000) g;

INSERT INTO operations_order_lines (id, order_id, branch_id, line_no, variant_id, item_name, variant_name, unit_price,
                                    quantity, amount, status, created_at, created_by, served_at, served_by,
                                    served_business_date, version)
SELECT gen_random_uuid(), o.id, o.branch_id, n, gen_random_uuid(), 'Cà phê sữa đá', 'M', 29000, 1, 29000,
       CASE WHEN o.number > 99960 THEN 'created' ELSE 'served' END, o.created_at, :staff,
       CASE WHEN o.number > 99960 THEN NULL ELSE o.created_at + interval '4 minutes' END,
       CASE WHEN o.number > 99960 THEN NULL ELSE :staff::uuid END,
       CASE WHEN o.number > 99960 THEN NULL ELSE o.business_date END, 4
FROM operations_orders o CROSS JOIN generate_series(1, 2) n;

-- One record every 5 seconds, newest last. One in a hundred is an identity record, over 500 users; one user
-- ("the rare resource") has five records, all among the oldest.
INSERT INTO audit_records (id, request_id, correlation_id, actor_id, action, resource_type, resource_id, occurred_at, branch_id, detail)
SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), :staff,
       CASE WHEN g % 100 = 0 THEN 'identity.user.updated' ELSE 'operations.order_line.preparation_started' END,
       CASE WHEN g % 100 = 0 THEN 'identity.user' ELSE 'operations.order_line' END,
       CASE WHEN g % 100 <> 0 THEN gen_random_uuid()
            WHEN g <= 500 THEN '00000000-0000-7000-8000-00000000eeee'::uuid
            ELSE md5(((g / 100) % 500)::text)::uuid END,
       now() - (2000000 - g) * interval '5 seconds',
       CASE WHEN g % 100 = 0 THEN NULL ELSE :branch::uuid END,
       CASE WHEN g % 100 = 0 THEN NULL ELSE '{"orderId":"00000000-0000-7000-8000-000000000001","stockMovements":4}'::jsonb END
FROM generate_series(1, 2000000) g;

RESET session_replication_role;
VACUUM (ANALYZE);
SELECT (SELECT count(*) FROM catalog_products) AS products, (SELECT count(*) FROM operations_orders) AS orders,
       (SELECT count(*) FROM operations_order_lines) AS lines, (SELECT count(*) FROM audit_records) AS audit_records;

-- Accent-insensitive catalog search. Forward-only; adds a derived column and
-- an index without changing stored product data.
--
-- unaccent and pg_trgm are trusted extensions: the database owner can create
-- them without superuser rights.
CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;

-- Lowercase and strip Vietnamese (and other Latin) diacritics: "Máy xay Đức"
-- becomes "may xay duc". unaccent() is only STABLE because its dictionary
-- could change; this wrapper pins the dictionary so the result can be stored
-- and indexed. Rebuild catalog_products.search_text if the rules ever change.
CREATE FUNCTION catalog_search_normalize(value TEXT) RETURNS TEXT
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    RETURN lower(public.unaccent('public.unaccent'::regdictionary, value));

-- Searchable labels for the fixed codes, in Vietnamese and English. They
-- mirror the catalog.category.* and catalog.condition.* web translations.
CREATE FUNCTION catalog_category_terms(code TEXT) RETURNS TEXT
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    RETURN CASE code
        WHEN 'espresso_machine' THEN 'Máy pha espresso Espresso machine'
        WHEN 'grinder' THEN 'Máy xay cà phê Coffee grinder'
        WHEN 'brewer' THEN 'Thiết bị pha thủ công Manual brewing brewer'
        WHEN 'water_treatment' THEN 'Lọc nước Water treatment filter'
        WHEN 'accessory' THEN 'Phụ kiện Accessory'
        WHEN 'spare_part' THEN 'Linh kiện thay thế Spare part'
        ELSE ''
    END;

CREATE FUNCTION catalog_condition_terms(code TEXT) RETURNS TEXT
    LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
    RETURN CASE code
        WHEN 'new' THEN 'Mới New'
        WHEN 'refurbished' THEN 'Tân trang Refurbished'
        WHEN 'used' THEN 'Đã qua sử dụng Used'
        ELSE ''
    END;

-- Normalized text matched by catalog searches: name, brand, model (also with
-- punctuation removed, so "ek43" finds "EK-43"), slug, and the category and
-- condition labels.
ALTER TABLE catalog_products ADD COLUMN search_text TEXT NOT NULL GENERATED ALWAYS AS (
    catalog_search_normalize(
        name || ' ' || brand || ' ' || model || ' '
        || regexp_replace(brand || model, '[^[:alnum:]]+', '', 'g') || ' '
        || slug || ' '
        || catalog_category_terms(category) || ' '
        || catalog_condition_terms(condition)
    )
) STORED;

-- Substring matching (LIKE '%term%') on the normalized text.
CREATE INDEX catalog_products_search ON catalog_products USING gin (search_text gin_trgm_ops);

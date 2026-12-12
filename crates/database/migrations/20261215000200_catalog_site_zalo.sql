-- The Zalo number shown as a contact action on the public website.
-- Forward-only; existing contact details keep an empty value.
ALTER TABLE catalog_site_settings
    ADD COLUMN zalo_phone TEXT NOT NULL DEFAULT ''
    CHECK (char_length(zalo_phone) <= 40 AND zalo_phone ~ '^[0-9 +().-]*$');

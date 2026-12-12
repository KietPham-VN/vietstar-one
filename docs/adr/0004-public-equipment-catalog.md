# ADR 0004 — Public equipment catalog and staff product management

**Status** Accepted for Phase 05. Search, SEO, photograph handling and the
permission set were updated by ADR 0005 (Phase 05.1).

Vietstar One's first customer-facing feature: a public coffee-equipment website
(home, catalog, product pages, contact) and an authenticated staff area for
managing products and their photographs. This ADR records the choices and the
defaults taken where the Phase 05 brief was silent: the brief received ended
after its second section.

## Context and constraints

- One modular monolith and one PostgreSQL database; no separate backend for
  the website, no CMS, no external storage service besides the existing
  S3-compatible bucket (Garage locally).
- Staff authenticate with the Phase 04 session cookie; every write is
  authorized on the server against the central permission catalog.
- Visitors are anonymous. They must never see drafts, archived products, or
  photographs of either.
- The design system (`DESIGN.md`) applies to the website too: flat surfaces,
  semantic tokens, no marketing hero, no invented statistics.

## Decision

### Module and data

A new `vietstar-catalog` module owns three tables (migration
`20261214000000_catalog.sql`):

- `catalog_products`: slug (unique, ASCII, used in URLs), name, brand, model,
  category, condition, summary, plain-text description, up to 40
  label/value specifications, optional whole-VND price (empty means "price on
  request"), status, `published_at`, and an optimistic-concurrency `version`.
- `catalog_product_images`: ordered photographs (position 0 is the cover),
  alt text, dimensions, size and SHA-256 of the upload, and the storage keys.
  Position uniqueness is deferred so a reorder is one transaction.
- `catalog_site_settings`: one versioned row of contact details shown on the
  website. Nothing is seeded; empty fields are hidden.

Categories (espresso machine, grinder, manual brewing, water treatment,
accessory, spare part) and conditions (new, refurbished, used) are fixed
enumerations in code, schema and protobuf. Adding one is a migration.

Lifecycle: `draft → published → draft`, `draft|published → archived`,
`archived → draft`. Publishing needs at least one photograph, and a published
product cannot lose its last one. Archived products are read-only.

Every command follows the Phase 03 pipeline: authorize, idempotency receipt
(create and upload), state change with version check, outbox event
(`catalog.product.created|updated|published|unpublished|archived|restored|images_changed`),
audit record, commit. No handler subscribes to the events yet; they stay
pending without blocking anything (ADR 0002).

### Permissions

Six codes join the central catalog, so roles and the effective-permission
inspector handle them like identity permissions: `catalog.products.read`
(staff list, drafts, private photographs), `.create`, `.update` (fields and
photographs), `.publish` (publish and unpublish), `.archive` (archive and
restore), and `catalog.site.update`. The administrator role receives them on
the next permission sync. Public reads need no permission.

### API

Three gRPC services in `vietstar.catalog.v1`, served next to the identity
services over gRPC-Web:

- `PublicCatalogService`: published product list (cursor pagination, filters
  by category, condition and a case-insensitive substring), product by slug,
  contact details. Anonymous, Origin-checked like the login call.
- `ProductService`: the staff operations above, each requiring the session
  cookie, the CSRF header and the matching permission.
- `SiteSettingsService`: contact details update.

Search is `ILIKE` over name, brand, model and slug, with `%`, `_` and `\`
escaped. It is not accent-insensitive; a trigram or full-text index can
replace it when the catalog grows.

### Photographs

- Uploads travel as `bytes` in a unary gRPC-Web call, so they reuse the
  session, CSRF and Origin checks; the product service alone accepts messages
  up to 11 MiB. Files are limited to 10 MiB and JPEG, PNG or WebP (sniffed
  from the content, not the name), at least 200 px and at most 12 000 px a
  side, with a 512 MiB decoder allocation cap.
- The server decodes, applies EXIF orientation, flattens transparency onto
  white and re-encodes two JPEG renditions (1600 px and 480 px longest edge,
  never upscaled). The original is not stored, so camera metadata (including
  GPS) never reaches the bucket or the website.
- Objects go to `catalog/products/{product}/{image}/{display|thumbnail}.jpg`
  before the database row is written. If the transaction fails, or an
  idempotent retry returns an earlier image, the new objects are deleted.
  Deleting a photograph removes its objects after the commit. A crash between
  the two steps can leave orphaned objects, never a row without objects;
  orphans are harmless and can be swept later by listing keys without rows.
- The HTTP listener serves `/media/catalog/{image}/{display|thumbnail}`.
  Photographs of published products are public (`Cache-Control: public,
  max-age=86400`). Others are returned only to a browser session holding
  `catalog.products.read` (`private, no-store`); everyone else gets 404, the
  same answer as for an unknown image. Responses carry `nosniff`, a sandboxing
  CSP and `Vary: Cookie`. Unpublishing does not purge copies already cached by
  browsers for up to a day.
- Storage settings come from `VIETSTAR_S3_ENDPOINT`, `_REGION`, `_BUCKET`,
  `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY`. Plain HTTP is accepted only for a
  loopback endpoint. With a database configured, the server refuses to start
  without them.

### Web

- The public website owns `/`, `/products`, `/products/:slug` and `/contact`.
  The staff dashboard moved from `/` to `/dashboard`, which is also where
  sign-in lands by default. Staff pages live under `/admin/products` and
  `/admin/site` in the existing shell, gated by the permissions above.
- The staff preview renders the same component as the public product page.
- Product descriptions are plain text, rendered as paragraphs; no HTML or
  Markdown is accepted, so nothing needs sanitizing.

## Consequences

- The website depends on the API and the bucket; there is no static export or
  server-side rendering, so search engines see a client-rendered page. SSR or
  pre-rendering is a separate decision.
- No prices are invented: products without a price say "price on request".
  Contact details stay hidden until staff enter them.
- Inventory, sales, warranty and repair remain out of scope; the catalog does
  not claim stock levels or availability.

# ADR 0005 — Storefront hardening: search, SEO, media, permissions

**Status** Accepted for Phase 05.1. Updates ADR 0004 where noted.

Phase 05.1 prepares the public catalog (ADR 0004) for business use without
rebuilding it. This ADR records what changed, why, and what remains limited.

## Vietnamese search

Search is accent- and case-insensitive: "may xay" finds "Máy xay", "da qua su
dung" finds products in "Đã qua sử dụng" condition, and "dau loc" finds
"Đầu lọc". Manufacturer names, models and slugs stay searchable ("mahlkonig",
"EK-43", "ek43").

- Migration `20261215000000_catalog_search.sql` enables the trusted
  extensions `unaccent` and `pg_trgm` and adds the stored generated column
  `catalog_products.search_text`. It holds the lowercased, unaccented name,
  brand, model, brand+model with punctuation removed, slug, and the Vietnamese
  and English labels of the category and condition.
- `catalog_search_normalize()` is an IMMUTABLE wrapper that pins the
  `unaccent` dictionary, so the column can be stored and indexed. `unaccent`
  maps đ/Đ to d. If the dictionary ever changes, rebuild the column.
- A GIN trigram index (`catalog_products_search`) serves `LIKE '%word%'`.
  Queries split on whitespace (at most 8 words). Every word must match, in any
  order. LIKE wildcards in the input are literal.
- Measured with 100,000 products on PostgreSQL 17 (local Docker): the planner
  chooses the trigram index by itself, and a search takes about 8 ms. At a few
  thousand rows a sequential scan is cheaper and PostgreSQL uses it; the test
  checks that the index can serve the query rather than forcing a plan.
- Listing without a query and searching are separate SQL statements, so a
  cached generic plan for plain listing never hides the index from searches.

Supersedes the ADR 0004 note that search was `ILIKE` and not
accent-insensitive.

## Public website SEO

Client-side metadata alone is not enough: Facebook, Zalo and most crawlers do
not run JavaScript. The Rust HTTP listener renders it instead; there is no
Node.js server or Next.js.

- `apps/server/src/website` renders, for `/`, `/products` (with optional
  `category`), `/products/{slug}` and `/contact`:
  - a unique `<title>` and meta description;
  - a canonical URL (`VIETSTAR_PUBLIC_URL` origin);
  - Open Graph tags (`og:title`, `og:description`, `og:url`, `og:image` with
    `secure_url`, type, size and alt), which Facebook and Zalo read;
  - Twitter card tags;
  - JSON-LD;
  - crawlable content: heading, facts, price, description paragraphs,
    specification table, photographs with alt text, and navigation links.
- JSON-LD uses verified data only:
  - `Product`: name, description, images, brand, model and category.
    `Offer` (price in VND, condition) appears only when staff entered a price.
    Availability is not tracked, so it is left out rather than guessed.
  - `BreadcrumbList`.
  - `Organization`, only once staff have entered a company name, and with
    only the phone, email and address they entered.
- HTTP status: an unknown, draft or archived product returns **404** with
  `noindex`. Searches and condition filters are `noindex, follow`. A category
  page is canonical on its own.
- `/sitemap.xml` lists the three site pages and every **published** product
  with `lastmod`. `/robots.txt` allows the website, disallows the staff
  portal, `/api/` and gRPC paths, and points at the sitemap.
- Text from the database is HTML-escaped. JSON-LD escapes `<`, `>` and `&`,
  so stored text cannot close the script element. Unit tests cover hostile
  names and descriptions.
- **Development:**
  - A small Vite plugin (`apps/web/vite.config.ts`) fetches
    `/api/site/page?path=…` from the server and places the result into Vite's
    `index.html`, with the page's status code.
  - Without the API, the plain document is served.
  - `robots.txt` and `sitemap.xml` are proxied.
- **Deployment:**
  - With `VIETSTAR_WEB_DIST` pointing at the built `apps/web/dist`, the HTTP
    listener serves the whole web application:
    - website pages as complete documents;
    - other files from the build;
    - `index.html` for staff routes.
  - Caddy then forwards everything except gRPC-Web to the HTTP listener.
- **Client navigation:** `useDocumentMeta` keeps the title, description,
  canonical URL and preview tags in step as visitors move between pages. It
  removes the server's structured data once it describes a different page.

**Limitations:**

- The server-rendered content is Vietnamese only. The English UI exists only
  client-side.
- The React app replaces the content on start (no hydration).
- Unknown non-product paths return the application document with status 200;
  the client shows its not-found page.
- The sitemap holds at most 49,000 products (one file).
- No production Caddy/hosting configuration exists in this repository yet,
  so the `VIETSTAR_WEB_DIST` mode is covered by unit tests and documentation,
  not by a deployed environment.

## Product photographs

Reviewed and hardened:

- **Content validation:**
  - The format is detected from the file signature (JPEG, PNG or WebP only;
    client MIME claims are ignored).
  - Every upload is fully decoded.
  - SVG, GIF and truncated files are rejected.
- **Limits:**
  - 10 MiB per upload, enforced by the gRPC decoder (11 MiB message cap) and
    again in the module.
  - Sides from 200 px to 12,000 px.
  - New: at most **50 megapixels**, checked from the image header before any
    pixel is decoded, so decompression bombs are rejected early.
  - A 512 MiB decoder allocation cap.
- **Bounded concurrency (new):**
  - At most two uploads are decoded and re-encoded at once
    (`CatalogConfig::image_jobs`).
  - Further uploads wait up to 30 s, then get `RESOURCE_EXHAUSTED`.
  - The slot moves into the blocking task, so a disconnecting client cannot
    free it while the work still runs.
- **Metadata:**
  - Only re-encoded renditions are stored (1600 px display and 480 px
    thumbnail, JPEG quality 85, orientation applied, transparency flattened
    onto white).
  - Originals, EXIF and GPS data are discarded. A test uploads a JPEG with a
    GPS-tagged Exif segment and checks that neither rendition contains it.
- **Object keys** are generated by the server
  (`catalog/products/{product}/{image}/{variant}.jpg`). No client input
  reaches a key.
- **Privacy:**
  - Renditions of drafts and archived products are served only to staff with
    `catalog.products.read`, as `private, no-store`, with
    `default-src 'none'; sandbox` and `nosniff`. Everyone else gets 404.
  - Published renditions are public. Their cache lifetime is now one hour
    (was one day), which bounds how long an unpublished photo can linger in
    shared caches.
- **Consistency:**
  - Renditions are written before the database transaction records them, and
    deleted after the transaction that removes them commits. The database
    never references a missing object.
  - A failed upload, a rejected transaction, or an idempotent replay deletes
    the objects it stored.
- **Orphan cleanup (new):**
  - A crash or storage error between those steps can only leave an
    unreferenced object.
  - The server sweeps object storage five minutes after start and every six
    hours. It deletes catalog renditions that no photograph references and
    that are older than one hour; the grace period protects in-flight
    uploads.
  - Photographs of archived products are referenced and kept.
- **WebP and responsive images:**
  - Card and gallery images now use `srcset` over the two existing
    renditions, so phones and card slots load the 480 px thumbnail and large
    or high-density screens the 1600 px rendition.
  - WebP output was evaluated and not adopted. The `image` crate encodes
    WebP losslessly only, which is larger than quality-85 JPEG for
    photographs. Lossy WebP needs libwebp, a C dependency.
  - A medium (≈960 px) rendition would need a backfill job for existing
    photographs.
  - Both stay possible follow-ups. Existing photographs are untouched.

## Catalog permissions

Seven codes now. The new one is `catalog.photos.manage`. Uploading, deleting,
reordering and describing photographs used to ride on
`catalog.products.update`:

| Code | Allows |
| --- | --- |
| `catalog.products.read` | Staff list and product pages, drafts, archived products, private photographs |
| `catalog.products.create` | Create drafts |
| `catalog.products.update` | Edit product details |
| `catalog.photos.manage` | Upload, describe, reorder and delete photographs |
| `catalog.products.publish` | Publish and unpublish; also required for any change to a published product |
| `catalog.products.archive` | Archive and restore |
| `catalog.site.update` | Public contact details, including the Zalo number |

- **Live content rule:** a published product's details and photographs are
  live on the website, so changing them needs `catalog.products.publish` in
  addition to `.update` or `.photos.manage`. Staff without it unpublish
  through someone who has it, or edit drafts. A published product keeps at
  least one photograph. Archived products are read-only.
- Migration `20261215000100_catalog_photos_permission.sql` preserves existing
  abilities. It grants the new code to every role holding
  `catalog.products.update`, and alongside every live direct grant of it with
  the same scope and expiry. The administrator role receives it at startup as
  before.
- Permissions are checked against the database on every request, so a
  revoked grant or role assignment applies to the next call. This is verified
  over the real gRPC listener (`crates/transport-grpc/tests/catalog.rs`) and
  in the browser.

## Storefront experience

- **Contact actions:**
  - Configurable Call (`tel:`) and Zalo (`https://zalo.me/{digits}`) actions
    come from the contact details. The Zalo number is a new field (migration
    `20261215000200_catalog_site_zalo.sql`).
  - Phone numbers need 8–15 digits.
  - On phones, the actions stay in a bar at the bottom of product pages.
- **Gallery:** previous and next controls, a position counter, and a link to
  the large rendition.
- **Loading and empty states:** product grids show card-shaped placeholders
  while loading. Empty states distinguish a filtered search (with a clear
  action) from an empty catalog (with a contact action).
- **Wording:** the home page no longer says the catalog mirrors inventory.
  No inventory integration exists.

## Infrastructure drift (Garage)

Terraform planned to replace `vietstar-one-local-garage`. The uploaded
`/etc/garage.toml` in the container and in state ends its last line with
CRLF. Every committed version of `infra/config/garage/garage.toml` ends with
LF. The container was created at 06:23 UTC, before the infrastructure commit,
from a working copy with that trailing carriage return.

`upload` content is replace-on-change for the Docker provider, so one byte
forces a new container. The two files are otherwise identical.

Changes that keep it from recurring:

- Terraform normalizes CRLF in uploaded Garage and Caddy files.
- `.gitattributes` keeps `infra/**` (and SQL, proto and shell files) LF in
  every checkout.

The pending replacement is not applied. Garage data and keys live in the
named volumes `vietstar-one-local-garage-meta` and `-data`. Those volumes are
separate resources, are not in the plan, and the container has
`remove_volumes = false`. The safe reconciliation procedure is in
`docs/infrastructure/local-development.md`.

## Intermittent role-access E2E failure

Reproduced under parallel workers. The Playwright trace shows the test
clicking **Create role**, then passing a URL check that `/admin/roles/new`
itself satisfied (`/admin/roles/[^/]+$`), then navigating away. The
navigation aborted the in-flight `CreateRole` request, and the role was
missing from the dropdown later.

The React `use()` warning in the log was a symptom of that navigation, not
the cause. The test now waits for the success notice and a URL that excludes
`new`; the new catalog test does the same. The application was correct.

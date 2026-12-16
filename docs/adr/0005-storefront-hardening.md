# ADR 0005 — Storefront hardening: search, SEO, media, permissions

**Status** Accepted for Phase 05.1. Updates ADR 0004 where noted. Superseded in its implementation by ADR 0007–0010 (the .NET, Angular and Keycloak stack, cutover 2026-12-15; Rust compatibility retired 2026-12-16): kept as history; where it names Rust, SQLx or React it describes the retired implementation.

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
- `/sitemap.xml` is a sitemap index (Phase 05.2). It lists
  `/sitemaps/pages.xml`, which holds the three site pages and every category
  page with a published product, and one `/sitemaps/products-{n}.xml` per
  40,000 published products in creation order, each with `lastmod`. There is
  no upper limit on the number of products.
- `/robots.txt` allows the website and disallows the staff portal (the same
  path list the server uses for `noindex`), `/api/` and gRPC paths. It
  points at the sitemap.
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
  - Since Phase 05.2, in this mode:
    - Unknown paths return **404** with the application document and
      `X-Robots-Tag: noindex`.
    - Staff routes return 200 with `noindex`.
    - A trailing slash redirects (301) to the address without it.
    - Directories are never listed.
  - **Caching:** hashed build files are `immutable` for a year, other build
    files are cached for an hour, and HTML documents are `no-cache`.
  - **Headers:** every HTML response carries a content security policy:
    - scripts only from the origin, plus the SHA-256 of each inline script
      in the built `index.html` (the theme bootstrap), computed at start;
    - `frame-ancestors 'none'`;
    - `X-Frame-Options: DENY`, `nosniff` and `Referrer-Policy: no-referrer`.
  - **Compression** is left to the TLS-terminating proxy (Caddy `encode`),
    which must be configured with the production deployment.
- **Client navigation:** `useDocumentMeta` keeps the title, description,
  canonical URL and preview tags in step as visitors move between pages. It
  removes the server's structured data once it describes a different page.

**Limitations:**

- The server-rendered content is Vietnamese only. The English UI exists only
  client-side.
- The React app replaces the content on start (no hydration). See **First
  paint** below for how that replacement stays invisible.
- The crawlable catalog page lists the first 48 products without pagination
  links. Every product is still reachable through the sitemap.
- Hydration was evaluated and rejected. The server document would have to
  match React's first render in both languages and themes, which would
  couple the Rust templates to the React component tree. Replacing the
  content keeps the two independent at the cost of one re-render on start.
- No production Caddy/hosting configuration exists in this repository yet,
  so the `VIETSTAR_WEB_DIST` mode is covered by unit tests and documentation,
  not by a deployed environment.

### First paint (issue #4)

A reload showed the server content unstyled or in a different layout before
the application appeared. Measured frame by frame (normal and hard reloads,
cold cache, Slow 4G with 4× CPU throttling, development and production), it
had three causes, none of them the theme:

1. **Development FOUC.** `main.tsx` imported `index.css`, which Vite serves
   as a module that injects a `<style>` once the module graph has run. Module
   scripts are deferred, so the server content in `#root` painted with
   browser defaults first. A production build linked the stylesheet in
   `<head>` and was not affected.
2. **A different layout.** The server content was a bare navigation line and
   headings in a narrow column, unlike the site frame (top bar with brand,
   theme control, staff link and navigation). Visitors saw it as unstyled
   and saw the page jump when the application replaced it.
3. **An empty frame.** The application rendered at once. Website pages load
   lazily, so React's first commit replaced the server content with an empty
   root while the page chunk downloaded (about 0.7 s on Slow 4G).

Resolution:

- `index.html` links `src/index.css` after the inline theme script, so the
  stylesheet is render-blocking in development as in production. Vite builds
  it into the hashed `<link>` as before.
- The server renders the site frame's structure: a header with the brand,
  the theme control, the staff portal link, the menu button and the
  navigation with `aria-current="page"`, then the main column. The theme
  control and the menu button are disabled until the application runs
  (which shows the saved theme and its icon); as in the application with its
  menu closed, the navigation shows from 768 px. `index.css` gives the frame
  the geometry and colors of `SiteLayout` and `SiteHeader`, class for class.
  This couples the frame, not the page content, to the React tree; the page
  content stays plain crawlable markup.
- `main.tsx` resolves the first route (`router.load()`) before the first
  render, so React replaces the server content with the complete page in one
  commit. The server content stays visible meanwhile, so nothing is delayed.
- `apps/web/e2e/website-first-paint.spec.ts` blocks the entry module to see
  the server document as first painted, and checks that the stylesheet is
  linked rather than injected, that its frame matches the application's in
  both themes at desktop and mobile widths, and that `#root` goes from server
  content to the application without an empty state.

Not changed: the web fonts use `font-display: swap`, so text first paints in
the system fallback and reflows slightly when Be Vietnam Pro arrives (FOUT,
not FOUC). The application behaves the same way on every screen.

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
  - Published renditions are public, as `public, no-cache` with a strong
    ETag (`"{image}-{variant}"`; a rendition's bytes never change for its
    image ID). Caches keep a copy but revalidate on every use. The server
    re-checks the product's status each time, answering 304 or 404, so an
    unpublished photograph stops being served at once. Copies visitors
    already downloaded cannot be recalled. 404 and 503 responses are
    `no-store`.
- **Consistency (upload intents, Phase 05.2):**
  - Before any object is written, an upload commits an intent row
    (`catalog_media_uploads`). It then writes the renditions. The AddImage
    transaction records the image and deletes the intent; it fails unless
    exactly one intent is consumed.
  - Deleting an image removes its row first and its objects after the
    transaction commits. The database never references a missing object.
  - A rejected upload or an idempotent replay deletes its objects and intent
    only after confirming that no image row exists for them.
  - After an ambiguous failure (the commit's outcome unknown, for example a
    lost acknowledgement), nothing is deleted. The objects stay with their
    intent for the sweep.
  - Before taking a processing slot, an upload checks the cheap conditions
    without locking: permission, product status, version and photograph
    count. An upload that would be refused is refused before any decoding.
    A retry with an idempotency key checks only permissions, so it can
    replay its stored result.
- **Orphan cleanup:**
  - The sweep deletes catalog renditions that neither a photograph nor a
    live intent references. Intents expire after 24 hours, since uploads are
    bounded by the request deadline. A one-hour storage-timestamp grace
    remains only as a backstop.
  - It runs only with `VIETSTAR_MEDIA_SWEEP=1`, five minutes after start and
    every six hours. Enable it only on the server whose database is
    authoritative for the bucket.
  - It holds a PostgreSQL advisory lock, so one replica sweeps at a time.
  - It reads the bucket in pages of 1,000 keys.
  - It deletes at most 1,000 objects per run.
  - It refuses to run when the database records no photograph while the
    bucket holds some. That is what a fresh, restored or mistaken database
    looks like.
  - Photographs of archived products are referenced and kept.
- **Processing memory (Phase 05.2):**
  - Each step now consumes its input: flattening reuses the decoded buffer,
    and the thumbnail is derived from the display rendition.
  - Measured with `cargo run --release -p vietstar-catalog --example
    media_peak`, which counts the peak heap use of `media::process`.
    Synthetic sources; output sizes are identical before and after.

    | Source | Peak before | Peak after | Time before | Time after |
    | --- | --- | --- | --- | --- |
    | 8000×6000 RGB PNG | 426 MiB | 289 MiB | 1760 ms | 764 ms |
    | 8000×6000 RGBA PNG | 503 MiB | 320 MiB | 1703 ms | 1060 ms |
    | 4000×3000 RGB PNG | 147 MiB | 113 MiB | 386 ms | 253 ms |

  - With two concurrent jobs, the processing budget is about 650 MiB.
- **WebP and responsive images:**
  - Card and gallery images now use `srcset` over the two existing
    renditions, so phones and card slots load the 480 px thumbnail and large
    or high-density screens the 1600 px rendition.
  - WebP output was not adopted. Correction (Phase 05.2): the `image`
    crate's WebP encoder is lossless only, which is larger than
    quality-85 JPEG for photographs. But `image-webp` 0.2.5, which it
    already depends on, has a pure-Rust lossy encoder when used directly, so
    lossy WebP does not require libwebp.
  - The JPEG encoder uses 4:4:4 sampling with the standard Huffman tables.
    4:2:0 sampling and optimised tables (for example the pure-Rust
    `jpeg-encoder` crate) would usually make files smaller.
  - Neither change was made, because no representative set of real product
    photographs exists to measure file size and visual quality. The
    development database has none, and the E2E images are synthetic. Both
    remain measured follow-ups; `media_peak` accepts photo files as
    arguments for that measurement.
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
- **Phase 05.2 changes:**
  - Every staff product command (create, update, status changes and
    photographs) also requires `catalog.products.read`. Each command returns
    the whole product, drafts included, and must not disclose it to a
    caller who cannot read it.
  - Archiving a *published* product also requires `catalog.products.publish`,
    because it takes the product off the website. Archiving a draft needs
    only `.archive`.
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

A second cause surfaced in Phase 05.4: one full parallel run saw the Users
link still in the navigation after revocation, while `permission-denied` was
shown. The confirmation dialog hides the rest of the page from the
accessibility tree while `RemoveRoleAssignment` runs, so
`getByRole('link', { name: roleName })` reached zero before the server had
removed anything. The user page then loaded `GetCurrentUser` with the old
grants (kept for its 30-second `staleTime`) and `ListUsers` after the commit.
A trace with the request held for 2 s showed both user-page calls starting
121 ms and 463 ms into the 2 033 ms removal. The test now waits for the dialog
to close, which happens only after the server confirmed, and holds the
request for 1.5 s on every run, so the race is certain rather than
load-dependent: without the wait it fails 3 out of 3 runs, and with it it
passed 10 serial and 8 parallel repeats and three full parallel runs (25/25
each). The application was correct; the server reads grants on every request.

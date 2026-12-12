# @vietstar/web

The Vietstar One browser application: the public website (`/`, `/products`,
`/contact`), the sign-in pages and the staff portal, in one React + Vite app
built from the shared `@vietstar/ui` design system. It talks to the API over
gRPC-Web with the generated `@vietstar/api-client`; in development Vite proxies
those calls, `/api` and `/media` to the local server (`vite.config.ts`).

Read `DESIGN.md` and `AGENTS.md` at the repository root before changing a
screen.

| Command | Purpose |
| --- | --- |
| `bun run dev` | Vite dev server on http://localhost:5173 |
| `bun run build` | Type-check and build to `dist/` |
| `bun run check:bundle` | After a build: entry-chunk size budget and public/staff code separation |
| `bun run test` | Vitest unit and component tests |
| `bun run lint` | Oxlint (`task lint:web` also type-checks `@vietstar/ui`) |
| `bun run test:e2e` | Playwright flows and axe checks against a running stack (see `task test:e2e`) |

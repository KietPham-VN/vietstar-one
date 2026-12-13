# @vietstar/web

The Vietstar One browser application: the public website (`/`, `/products`,
`/contact`), the sign-in pages and the staff portal, in one React app built with Vite+ (`vp`)
built from the shared `@vietstar/ui` design system. It talks to the API over
gRPC-Web with the generated `@vietstar/api-client`; in development `vp dev` proxies
those calls, `/api` and `/media` to the local server (`vite.config.ts`).

Read `DESIGN.md` and `AGENTS.md` at the repository root before changing a
screen.

| Command | Purpose |
| --- | --- |
| `bun run dev` | `vp dev` on http://localhost:5173 |
| `bun run build` | `tsc -b`, then `vp build` (Rolldown) to `dist/` |
| `bun run check:bundle` | After a build: entry-chunk size budget and public/staff code separation |
| `bun run test` | `vp test run`: Vitest unit and component tests (Node) |
| `bun run check` | `vp check`: Oxfmt format check and Oxlint (`vp check --fix` applies both) |
| `bun run typecheck` | `tsc -b` |
| `bun run lint` | `vp lint` only (`task lint:web` runs the format, lint and type checks of web and `@vietstar/ui`) |
| `bun run test:e2e` | Playwright flows and axe checks against a running stack (see `task test:e2e`) |

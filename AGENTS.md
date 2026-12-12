# Vietstar One repository workflow

- Work and commit directly on `main`. Push to `origin/main` when the authorized remote is available. Create a feature branch or pull request only when the owner explicitly requests it.
- Keep Conventional Commits focused and preserve existing user changes. Never force-push to `main`, rewrite published history, or commit secrets, credentials, Terraform state, or local environment overrides.
- Before pushing, run the applicable Rust format, check, Clippy and test commands, Buf lint/build/generation, TypeScript and frontend build/tests, and Terraform format/validate and infrastructure smoke checks. Report real failures and any unavailable checks.
- After pushing, monitor GitHub Actions and fix failures on `main`. Verify the resulting CI status and clean working tree.
- Use isolated worktrees or separate file ownership for parallel work. Only the main orchestrator may integrate and push. Use one Terraform operator per state.
- Destructive infrastructure operations, secret rotation, data deletion, and irreversible changes require explicit owner authorization.

## Frontend design-system compliance

- `DESIGN.md` is the authoritative design contract. Read it before changing any screen; exported mock-ups are visual references, never code to paste.
- Build screens from `@vietstar/ui` (`packages/ui`). Extend or add a shared component there instead of duplicating markup or styling in `apps/web`.
- Use only the semantic tokens and type scale from `packages/ui/src/theme.css`. No raw palette classes (`slate-*`, `red-*`, ...), hard-coded colors, arbitrary font sizes, or radii above 8 px in feature code.
- Prohibited: gradients, glassmorphism or `backdrop-blur`, neumorphism, decorative blobs or illustrations, excessive rounded corners or animation, landing-page heroes inside the app, and generic AI-dashboard styling.
- Show real API data only. Never present fake statistics, sample records, invented permissions, or unimplemented business operations as working features; future modules stay out of navigation until their backend exists.
- Light is the default theme, also when the operating system is dark; Dark and System are explicit user choices handled only by `ThemeProvider` in `@vietstar/ui` and the `index.html` bootstrap.
- Every screen supports light and dark themes, Vietnamese and English (keys kept in sync in `apps/web/src/i18n`), keyboard operation, and the loading, empty, error, permission-denied and session-expired states.
- Keep the stack: React, Vite, Bun workspaces, Tailwind CSS, shadcn/ui-style Radix components, Lucide React, TanStack Router/Query/Form/Table, Connect-Query and the generated protobuf clients. Do not introduce Next.js, Firebase, Supabase, external authentication, or a replacement backend.
- Frontend changes must pass `task lint:web`, the web unit tests and build, and `task test:e2e` (Playwright flows plus axe WCAG 2.1 AA checks in both themes). Review UI changes with real browser screenshots (`E2E_SCREENSHOTS=1`) against the approved references before committing.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- When graphify-out/graph.json exists, use the graph before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. For a precise structural lookup, run a terse `file:line` command — `graphify def NAME`, `graphify callers NAME` / `graphify callees NAME` (add `--depth 3` for callers of callers), `graphify chain FROM TO`, `graphify importers FILE`, `graphify tests NAME`, or `graphify outline FILE`; `callers` already cross-checks with rg, so do not grep again to confirm. Use `graphify query "<question>"` for a broad question about how a feature spans files. Read raw files only for the lines these commands point to. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.

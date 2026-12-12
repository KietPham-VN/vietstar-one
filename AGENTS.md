# Vietstar One repository workflow

- Work and commit directly on `main`. Push to `origin/main` when the authorized remote is available. Create a feature branch or pull request only when the owner explicitly requests it.
- Keep Conventional Commits focused and preserve existing user changes. Never force-push to `main`, rewrite published history, or commit secrets, credentials, Terraform state, or local environment overrides.
- Before pushing, run the applicable Rust format, check, Clippy and test commands, Buf lint/build/generation, TypeScript and frontend build/tests, and Terraform format/validate and infrastructure smoke checks. Report real failures and any unavailable checks.
- After pushing, monitor GitHub Actions and fix failures on `main`. Verify the resulting CI status and clean working tree.
- Use isolated worktrees or separate file ownership for parallel work. Only the main orchestrator may integrate and push. Use one Terraform operator per state.
- Destructive infrastructure operations, secret rotation, data deletion, and irreversible changes require explicit owner authorization.

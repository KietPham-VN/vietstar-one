# Vietnamese-only Frontend Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove frontend translation support, retaining Vietnamese.
**Architecture:** Inline fixed Vietnamese text; keep shared behavior in domain label and formatting helpers. Remove language state and dependencies completely.
**Tech Stack:** Existing React, Vite, Bun and shared UI.
**Spec:** docs/superpowers/specs/2026-12-13-vietnamese-only-design.md

## Global Constraints

Work on `chore/remove-frontend-i18n` per the owner's updated branch policy; preserve existing changes. Keep themes, keyboard access and business operations intact. No secret access. Keep changes local until the owner requests a push.

## Review Focus

Stored English preferences must not affect rendering; unknown enum values retain readable fallbacks; interpolation preserves user content; counts remain accurate; error boundaries work without providers.

### Task 1: Remove translation infrastructure and use Vietnamese copy

- [x] Add a regression asserting Vietnamese UI with a stored English preference and no language control; run it and observe failure.
- [x] Replace translation calls, including interpolation and enum/navigation labels, with Vietnamese text; remove translator arguments from helpers and callers.
- [x] Remove language controls, provider, startup wait, dictionaries and dependencies. Fix formatting to vi-VN.
- [x] Update unit/E2E fixtures and documentation. Run lint, tests, build, bundle and architecture checks.
- [x] Review browser screenshots in both themes and obtain an independent code review. Website E2E passes; authenticated E2E is unavailable without the admin environment variables.

The owner requested a feature branch and local changes only. No commit or push has been made; CI has not run for these changes.

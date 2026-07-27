# notion-helpers — agent notes

This is the **shared helpers package** for everything that writes to Notion across the joachimwernersson ecosystem. Both sync Actions (notion-reelcast-sync, notion-workers-sync) and Notion-hosted workers (calendar-sync, episode-sync) import from here.

## Critical invariants

1. **Cost is REQUIRED on `writeRunRow`.** The `cost` arg is typed as a discriminated union — `{kind:"anthropic"}`, `{kind:"notion"}`, or `{kind:"none"}`. Removing the requirement defeats the whole point: every Run row must record what it cost. Use `kind:"none"` for genuinely free work, not for "I didn't bother measuring."

2. **`validateNotionProperty` runs before every write.** The rewriter validates every proposed change before patching Notion. Skipping validation = potentially corrupting database state.

3. **Never invent Notion page UUIDs.** `rewriteRecord` exposes `makeNotionSearchTool` to the LLM so Claude can look up real UUIDs. If you're tempted to construct a UUID in code, you're doing something wrong.

4. **The package is consumed by multiple repos via GitHub URL.** Breaking changes to exports require updating every consumer. Bump `version` in package.json when you do.

## Adding a new helper

Anything that's used by 2+ repos belongs here. Anything used by only one repo belongs in that repo.

When in doubt: if you're about to copy-paste a function from one repo to another, stop and add it here instead.

## Per-database conventions

`rewriteRecord` takes a `dbConvention` string from the caller. Each consuming repo owns its own per-database conventions (Reelcast has 12 databases worth, notion-workers will have its own set). The conventions live with the caller, not here — this package stays scope-agnostic.

## When a new Anthropic model ships

Add it to `ANTHROPIC_RATES` in `src/cost.ts`. The unknown-model test will fail until you do.

## Testing

All tests are unit tests with stubbed Notion + Anthropic clients — no network. Run `bun test` before pushing.

## What does NOT live here

- Sync orchestration (commit walking, file → record routing) — that's per-repo
- Per-database conventions / prompts — per-repo
- GitHub Actions workflow files — per-repo
- Schema definitions for specific Notion databases — those live in the docs of whoever owns the database

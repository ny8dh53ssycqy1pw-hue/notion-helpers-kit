# notion-helpers-kit

Shared helpers for Notion sync Actions and Notion-hosted workers.

Consumed by:

- `joachimwernersson/reelcast` (the `notion-reelcast-sync` Action)
- `joachimwernersson/notion-workers` (the `notion-workers-sync` Action, plus calendar-sync and episode-sync)

## Why this exists

Multiple repos write to the same Notion 🏃 Runs database and rewrite the same 12-database code mirror. Copy-pasting helpers between them was guaranteed drift. This package is the single source of truth.

## What's in it

| Export | Purpose |
|---|---|
| `writeRunRow` | Canonical writer for the 🏃 Runs database. Cost is a REQUIRED arg — TypeScript forces every caller to declare it. |
| `computeAnthropicCost` + `sumAnthropicUsage` | Turns Anthropic SDK `usage` into tokens + USD. Knows per-model rates. |
| `validateNotionProperty` | Type-checks a proposed property value before writing. Catches invalid select options, malformed UUIDs, type mismatches. |
| `makeNotionSearchTool` | Anthropic tool definition + executor so Claude can look up real Notion page UUIDs (never hallucinate relations). |
| `rewriteRecord` | The LLM-driven rewriter. Fetches a Notion record (properties + body), asks Claude what to update, validates each change, writes. |

## Install

```bash
bun add github:joachimwernersson/notion-helpers
```

## Usage

```ts
import { writeRunRow, computeAnthropicCost, sumAnthropicUsage } from "notion-helpers";
import { Client } from "@notionhq/client";
import Anthropic from "@anthropic-ai/sdk";

const notion = new Client({ auth: process.env.NOTION_TOKEN });
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ... do work, collect Anthropic usage from each call ...
const usages = []; // res.usage from each anthropic.messages.create

const totalUsage = sumAnthropicUsage(usages);
const cost = computeAnthropicCost(totalUsage, "claude-opus-4-7");

await writeRunRow({
  notion,
  runsDataSourceId: "ds_runs_id",
  workerPageId: "worker_page_id",
  summary: "Synced 3 commits",
  status: "Succeeded",
  startedAt: new Date(...),
  finishedAt: new Date(...),
  description: "Stamped 12 records, rewrote 3 bodies.",
  cost: { kind: "anthropic", tokens: cost.tokens, usd: cost.usd },
});
```

## Testing

```bash
bun test       # all tests
bun typecheck  # TypeScript check
```

## Adding a new helper

1. Add the implementation in `src/<helper>.ts`.
2. Add tests in `tests/<helper>.test.ts`.
3. Re-export from `src/index.ts`.
4. Add a subpath entry to `package.json#exports`.

## Updating Anthropic rates

Edit `ANTHROPIC_RATES` in `src/cost.ts`. Add a new model with rates per 1M tokens (input / output / cache write / cache read). Tests will catch any model that's missing from the table.

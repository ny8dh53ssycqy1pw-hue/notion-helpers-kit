/**
 * writeRunRow — canonical writer for the 🏃 Runs database.
 *
 * Both Notion-hosted workers (calendar-sync, episode-sync) and GitHub-Action
 * syncs (notion-workers-sync, notion-reelcast-sync) write to the same Runs
 * DB. The shape of a Run row should be identical across them.
 *
 * Cost is REQUIRED. The type system forces every caller to declare it:
 *   - `{ kind: "anthropic", tokens, usd }` for callers that invoke Anthropic
 *   - `{ kind: "notion", credits }` for Notion-hosted workers
 *   - `{ kind: "none" }` for the rare worker that does no paid work
 *
 * If a future worker forgets to pass cost info, TypeScript won't compile.
 * That's the forcing function — better than a rule in a doc.
 */

import type { Client } from "@notionhq/client";

export type RunCost =
  | { kind: "anthropic"; tokens: number; usd: number }
  | { kind: "notion"; credits: number }
  | { kind: "none" };

export interface WriteRunRowArgs {
  /** Notion client with a token that can write to the Runs DB. */
  notion: Client;
  /** Data source ID of the target 🏃 Runs database. */
  runsDataSourceId: string;
  /** Page ID of the 👷 Worker this run belongs to. */
  workerPageId: string;

  /** ≤10 words, plain English, sentence case. Goes into the title column. */
  summary: string;
  status: "Succeeded" | "Failed";
  startedAt: Date;
  finishedAt: Date;
  /** 1–2 sentences, plain English. Goes into the Description column. */
  description: string;
  /** Failure text. Empty string when status is Succeeded. */
  errors?: string;
  /** Optional commit SHA. */
  commitSha?: string;

  /**
   * Required. Forces every caller to think about cost.
   * Use `{ kind: "none" }` for workers that don't incur cost.
   */
  cost: RunCost;

  /**
   * Optional select options.
   * Defaults: Trigger=Automatic, Env=Prod.
   */
  trigger?: string;
  env?: string;
}

const NOTION_RICH_TEXT_MAX = 1900;

// Stable property ID for the 🏃 Runs "Worker" relation. A property ID survives
// a column rename; the name does not. Used verbatim as the write key (Notion
// accepts a property ID in place of the name). Percent-encoded exactly as the
// Notion API returns it. All Run rows go to the one shared Runs DB, so this is
// safe to pin here.
const RUNS_WORKER_RELATION_PROP = "BS%3BD";

export async function writeRunRow(args: WriteRunRowArgs): Promise<void> {
  const properties: Record<string, unknown> = {
    Summary: { title: [{ type: "text", text: { content: args.summary } }] },
    Status: { status: { name: args.status } },
    Started: { date: { start: toStockholmISO(args.startedAt) } },
    Finished: { date: { start: toStockholmISO(args.finishedAt) } },
    "Duration (sec)": {
      number: Math.round((args.finishedAt.getTime() - args.startedAt.getTime()) / 1000),
    },
    Trigger: { select: { name: args.trigger ?? "Automatic" } },
    Env: { select: { name: args.env ?? "Prod" } },
    [RUNS_WORKER_RELATION_PROP]: { relation: [{ id: args.workerPageId }] },
    Description: {
      rich_text: [{ type: "text", text: { content: (args.description ?? "").slice(0, NOTION_RICH_TEXT_MAX) } }],
    },
    Errors: {
      rich_text: [{ type: "text", text: { content: (args.errors ?? "").slice(0, NOTION_RICH_TEXT_MAX) } }],
    },
  };

  if (args.commitSha) {
    properties["Commit SHA"] = {
      rich_text: [{ type: "text", text: { content: args.commitSha } }],
    };
  }

  // Cost fields — populated based on kind. The Runs DB has both `Credits used`
  // and `Cost (USD)` plus `Tokens used`. A row fills the relevant ones and
  // leaves the others empty. That's the design.
  switch (args.cost.kind) {
    case "anthropic":
      properties["Tokens used"] = { number: args.cost.tokens };
      properties["Cost (USD)"] = { number: args.cost.usd };
      break;
    case "notion":
      properties["Credits used"] = { number: args.cost.credits };
      break;
    case "none":
      // intentionally leave all cost fields empty
      break;
  }

  await args.notion.pages.create({
    parent: { data_source_id: args.runsDataSourceId },
    properties,
  } as never);
}

// ISO-8601 with the Europe/Stockholm offset. The sync Actions all run in
// Stockholm time; keeping timestamps in the same zone makes the Runs table
// easier to scan.
export function toStockholmISO(date: Date): string {
  const dtf = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value] as const));
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const offsetMin = Math.round((asIfUtc - date.getTime()) / 60000);
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const oh = String(Math.floor(abs / 60)).padStart(2, "0");
  const om = String(abs % 60).padStart(2, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${ms}${sign}${oh}:${om}`;
}

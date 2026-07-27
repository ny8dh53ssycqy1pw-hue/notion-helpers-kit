/**
 * rewriteRecord — the LLM-driven half of the auto-sync flow.
 *
 * For a single Notion record + file diff, asks Claude:
 *   "Here's the file diff. Here are the current properties (typed). Here's
 *    the current page body. Return JSON describing which properties (and/or
 *    title and/or body) should be updated, or {} if everything is still
 *    accurate."
 *
 * Then validates every proposed change before writing. Anything that fails
 * validation is skipped and reported in `skipped`. No bad data ever lands
 * in Notion.
 *
 * For relations, Claude has access to a `notion_search` tool — it asks for
 * real UUIDs instead of inventing them.
 *
 * Returns the applied changes, skipped changes (with reasons), and the
 * Anthropic usage across all calls so the caller can aggregate cost.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { Client } from "@notionhq/client";
import type { AnthropicUsage } from "./cost.ts";
import { makeNotionSearchTool } from "./search-tool.ts";
import {
  validateNotionProperty,
  type PropertySchema,
  type ValidateResult,
} from "./validate.ts";

export interface RewriteRecordArgs {
  notion: Client;
  anthropic: Anthropic;
  model: string;

  /** Page to rewrite. */
  pageId: string;
  /** Friendly key used in dbConvention/logging (e.g. "utility", "worker"). */
  dbKey: string;
  /**
   * Per-database guidance to feed the LLM about what each property + body
   * should contain. Lives in the caller because conventions are project-specific.
   */
  dbConvention: string;

  filePath: string;
  /** Unified diff text for the file. */
  diff: string;

  /**
   * Optional databases the LLM can search for relation UUIDs. Pass a
   * { friendlyName: dataSourceId } map. The LLM sees the friendly names.
   */
  searchDatabases?: Record<string, string>;

  /** Cap on tool-use iterations. Defaults to 4. */
  maxToolCalls?: number;
}

export interface AppliedChanges {
  /** Property names that were updated. */
  properties: string[];
  /** True if the page body got rewritten. */
  bodyChanged: boolean;
  /** Old → new title if the title was renamed; null otherwise. */
  titleRename: { from: string; to: string } | null;
}

export interface SkippedChange {
  field: string;
  reason: string;
}

export interface RewriteResult {
  applied: AppliedChanges;
  skipped: SkippedChange[];
  /** All Anthropic API usages in this rewrite, for cost aggregation. */
  usages: AnthropicUsage[];
  /** Human-readable explanation of why each change was made. */
  reasoning: string;
}

interface FetchedRecord {
  title: { propName: string; value: string };
  properties: Record<string, { schema: PropertySchema; current: unknown }>;
  body: { plainText: string; isRich: boolean; blockIds: string[] };
}

/** Top-level entry point. Fetches the page, asks the LLM, applies changes. */
export async function rewriteRecord(args: RewriteRecordArgs): Promise<RewriteResult> {
  const usages: AnthropicUsage[] = [];

  // 1. Fetch current state of the Notion record (properties + body + schema).
  const record = await fetchRecord(args.notion, args.pageId);

  // 2. Set up the notion_search tool if databases were provided.
  const search = args.searchDatabases
    ? makeNotionSearchTool({ notion: args.notion, databases: args.searchDatabases })
    : null;

  // 3. Build the prompt and call Claude, handling tool-use loop.
  const proposal = await callLLM({
    anthropic: args.anthropic,
    model: args.model,
    record,
    args,
    search,
    usages,
    maxToolCalls: args.maxToolCalls ?? 4,
  });

  // 4. Validate every proposed change, then write whatever passes.
  const { applied, skipped } = await applyChanges({
    notion: args.notion,
    pageId: args.pageId,
    record,
    proposal,
  });

  return { applied, skipped, usages, reasoning: proposal.reasoning ?? "" };
}

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------

async function fetchRecord(notion: Client, pageId: string): Promise<FetchedRecord> {
  const page = (await notion.pages.retrieve({ page_id: pageId })) as {
    properties: Record<string, { type: string } & Record<string, unknown>>;
  };

  // Build property snapshots. We need the schema (type + options for selects)
  // to validate, and the current value to show the LLM.
  const properties: FetchedRecord["properties"] = {};
  let title: FetchedRecord["title"] = { propName: "Name", value: "" };

  for (const [name, prop] of Object.entries(page.properties)) {
    const schema = inferSchema(prop);
    const current = readCurrentValue(prop);
    properties[name] = { schema, current };
    if (prop.type === "title") {
      title = { propName: name, value: String(current ?? "") };
    }
  }

  // Fetch body blocks.
  const blocks: Array<{ id: string; type: string; paragraph?: { rich_text: { plain_text: string }[] } }> = [];
  let cursor: string | undefined;
  do {
    const res = await notion.blocks.children.list({
      block_id: pageId,
      start_cursor: cursor,
      page_size: 100,
    });
    blocks.push(...(res.results as typeof blocks));
    cursor = res.has_more ? res.next_cursor ?? undefined : undefined;
  } while (cursor);

  let isRich = false;
  const paragraphs: string[] = [];
  const blockIds: string[] = [];
  for (const b of blocks) {
    blockIds.push(b.id);
    if (b.type !== "paragraph") {
      isRich = true;
      continue;
    }
    paragraphs.push((b.paragraph?.rich_text ?? []).map((t) => t.plain_text).join(""));
  }

  return {
    title,
    properties,
    body: { plainText: paragraphs.join("\n\n").trim(), isRich, blockIds },
  };
}

function inferSchema(prop: { type: string } & Record<string, unknown>): PropertySchema {
  const type = prop.type as PropertySchema["type"];
  // For select-family, extract option names.
  if (type === "select" || type === "status") {
    const inner = prop[type] as { options?: { name: string }[] } | null;
    return { type, options: inner?.options?.map((o) => o.name) };
  }
  if (type === "multi_select") {
    const inner = prop.multi_select as { options?: { name: string }[] } | null;
    return { type, options: inner?.options?.map((o) => o.name) };
  }
  return { type };
}

function readCurrentValue(prop: { type: string } & Record<string, unknown>): unknown {
  const type = prop.type;
  switch (type) {
    case "title":
    case "rich_text": {
      const arr = (prop[type] ?? []) as { plain_text: string }[];
      return arr.map((t) => t.plain_text).join("");
    }
    case "select":
    case "status":
      return (prop[type] as { name: string } | null)?.name ?? null;
    case "multi_select":
      return ((prop.multi_select as { name: string }[]) ?? []).map((o) => o.name);
    case "url":
    case "email":
    case "phone_number":
      return prop[type] ?? null;
    case "number":
      return prop.number ?? null;
    case "checkbox":
      return prop.checkbox ?? null;
    case "date":
      return (prop.date as { start: string } | null)?.start ?? null;
    case "relation":
      return ((prop.relation as { id: string }[]) ?? []).map((r) => r.id);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// LLM
// ---------------------------------------------------------------------------

interface Proposal {
  property_updates?: Record<string, unknown>;
  title_rename?: string | null;
  body?: string | null;
  reasoning?: string;
}

const SYSTEM_PROMPT = [
  "You are the Notion record rewriter for a code-mirror database.",
  "You'll see a file diff and the current Notion record (title, properties, body).",
  "Decide which fields the diff invalidates. Propose only those updates. Leave anything still accurate exactly as it was.",
  "",
  "When you are ready to finalize, call the `submit_proposal` tool exactly once.",
  "Do not respond with prose explanations — your decision must be delivered via the tool call.",
  "If you need to look up a Notion page UUID, call `notion_search` first, then `submit_proposal`.",
  "",
  "Property value formats:",
  '  text / rich_text: string',
  '  url / email: string ("" to clear)',
  '  number: number',
  '  checkbox: boolean',
  '  select / status: option name (must be in the listed options) or null',
  '  multi_select: array of option names',
  '  date: ISO-8601 string',
  '  relation: array of Notion page UUIDs — USE the notion_search tool to find UUIDs, never invent them',
  "",
  "Rules:",
  '- Omit fields you are NOT changing from property_updates. Do not echo current values.',
  '- title_rename: only set when the file was renamed or the concept fundamentally changed.',
  '- body: only set when the diff invalidates the current body. Set to null otherwise.',
  '- For select properties, only use values from the listed options. If the right value is not in the options list, leave it unchanged.',
  '- Never invent a relation UUID. Always look it up with notion_search first.',
].join("\n");

const SUBMIT_PROPOSAL_TOOL = {
  name: "submit_proposal",
  description:
    "Submit your final decision for updating this Notion record. Call this exactly once when ready. " +
    "Pass empty property_updates and null for title_rename/body if nothing should change.",
  input_schema: {
    type: "object" as const,
    properties: {
      property_updates: {
        type: "object",
        description:
          "Map of property name to new value. Omit properties you are not changing. " +
          "Use an empty object if nothing should change.",
        additionalProperties: true,
      },
      title_rename: {
        type: ["string", "null"],
        description: "New title, or null if the title should not change.",
      },
      body: {
        type: ["string", "null"],
        description: "New full body markdown, or null to leave the body unchanged.",
      },
      reasoning: {
        type: "string",
        description: "One short paragraph explaining what changed and why.",
      },
    },
    required: ["property_updates", "title_rename", "body", "reasoning"],
  },
};

async function callLLM(opts: {
  anthropic: Anthropic;
  model: string;
  record: FetchedRecord;
  args: RewriteRecordArgs;
  search: ReturnType<typeof makeNotionSearchTool> | null;
  usages: AnthropicUsage[];
  maxToolCalls: number;
}): Promise<Proposal> {
  const userContent = buildUserMessage(opts.args, opts.record);
  const tools: unknown[] = [SUBMIT_PROPOSAL_TOOL];
  if (opts.search) tools.push(opts.search.definition);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const messages: any[] = [{ role: "user", content: userContent }];
  let iterations = 0;

  while (iterations <= opts.maxToolCalls) {
    const res = await opts.anthropic.messages.create({
      model: opts.model,
      max_tokens: 4000,
      system: SYSTEM_PROMPT,
      tools: tools as never,
      messages,
    });
    opts.usages.push(res.usage as AnthropicUsage);

    const toolUses = res.content.filter((b) => b.type === "tool_use") as Array<{
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
    }>;

    // If the model called submit_proposal, that's the terminal action.
    const submitCall = toolUses.find((tu) => tu.name === "submit_proposal");
    if (submitCall) {
      return submitCall.input as Proposal;
    }

    // Otherwise, handle any notion_search calls and continue the loop.
    if (toolUses.length > 0) {
      messages.push({ role: "assistant", content: res.content });
      const toolResults: Array<{ type: string; tool_use_id: string; content: string }> = [];
      for (const tu of toolUses) {
        if (tu.name === "notion_search" && opts.search) {
          try {
            const hits = await opts.search.execute(tu.input as never);
            toolResults.push({
              type: "tool_result",
              tool_use_id: tu.id,
              content: JSON.stringify(hits),
            });
          } catch (err) {
            toolResults.push({
              type: "tool_result",
              tool_use_id: tu.id,
              content: `Error: ${(err as Error).message}`,
            });
          }
        } else {
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: `Unknown tool: ${tu.name}`,
          });
        }
      }
      messages.push({ role: "user", content: toolResults });
      iterations++;
      continue;
    }

    // No tool calls and no submit_proposal — model responded with prose.
    // Remind it to use the tool. Counts against the iteration budget.
    messages.push({ role: "assistant", content: res.content });
    messages.push({
      role: "user",
      content:
        "You did not call submit_proposal. Call the submit_proposal tool now with your decision. " +
        "If nothing should change, call it with property_updates={}, title_rename=null, body=null.",
    });
    iterations++;
  }

  throw new Error(
    `rewriteRecord: model did not call submit_proposal within ${opts.maxToolCalls} iterations`,
  );
}

function buildUserMessage(args: RewriteRecordArgs, record: FetchedRecord): string {
  const propsSnapshot = Object.entries(record.properties)
    .map(([name, p]) => {
      const opts =
        p.schema.options && p.schema.options.length > 0
          ? ` (options: ${p.schema.options.join(", ")})`
          : "";
      return `  ${name} [${p.schema.type}${opts}]: ${JSON.stringify(p.current)}`;
    })
    .join("\n");

  return [
    `Database key: ${args.dbKey}`,
    `Database convention:\n${args.dbConvention}`,
    "",
    `File: ${args.filePath}`,
    "",
    `Current title: ${record.title.value}`,
    "",
    "Current properties:",
    propsSnapshot,
    "",
    "Current body:",
    record.body.plainText || "(empty)",
    "",
    record.body.isRich
      ? "NOTE: This body contains non-paragraph blocks (headings, lists, tables). Leave body=null. Only update properties and title."
      : "",
    "",
    `File diff:`,
    "```diff",
    args.diff,
    "```",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

async function applyChanges(opts: {
  notion: Client;
  pageId: string;
  record: FetchedRecord;
  proposal: Proposal;
}): Promise<{ applied: AppliedChanges; skipped: SkippedChange[] }> {
  const applied: AppliedChanges = { properties: [], bodyChanged: false, titleRename: null };
  const skipped: SkippedChange[] = [];
  const propUpdates: Record<string, unknown> = {};

  // Title rename
  if (opts.proposal.title_rename && opts.proposal.title_rename !== opts.record.title.value) {
    propUpdates[opts.record.title.propName] = {
      title: [{ type: "text", text: { content: opts.proposal.title_rename } }],
    };
    applied.titleRename = {
      from: opts.record.title.value,
      to: opts.proposal.title_rename,
    };
  }

  // Property updates — validate each one.
  for (const [name, proposed] of Object.entries(opts.proposal.property_updates ?? {})) {
    const slot = opts.record.properties[name];
    if (!slot) {
      skipped.push({ field: name, reason: `no such property on this record` });
      continue;
    }
    const v: ValidateResult<unknown> = validateNotionProperty(slot.schema, proposed);
    if (!v.ok) {
      skipped.push({ field: name, reason: v.reason });
      continue;
    }
    const apiValue = toApiValue(slot.schema, v.value);
    if (apiValue === undefined) {
      skipped.push({ field: name, reason: `serializer doesn't support type ${slot.schema.type}` });
      continue;
    }
    propUpdates[name] = apiValue;
    applied.properties.push(name);
  }

  if (Object.keys(propUpdates).length > 0) {
    await opts.notion.pages.update({
      page_id: opts.pageId,
      properties: propUpdates,
    } as never);
  }

  // Body rewrite — only when not skipped (proposal.body === null means
  // "still accurate", proposal.body === undefined means "didn't consider").
  // Don't touch rich bodies (v1 safety).
  if (
    opts.proposal.body !== null &&
    opts.proposal.body !== undefined &&
    !opts.record.body.isRich &&
    opts.proposal.body.trim() !== opts.record.body.plainText
  ) {
    await replaceBody(opts.notion, opts.pageId, opts.record.body.blockIds, opts.proposal.body);
    applied.bodyChanged = true;
  }

  return { applied, skipped };
}

function toApiValue(schema: PropertySchema, value: unknown): unknown {
  switch (schema.type) {
    case "title":
    case "rich_text":
    case "text":
      return {
        rich_text: [{ type: "text", text: { content: String(value ?? "") } }],
      };
    case "url":
    case "email":
    case "phone_number":
      return { [schema.type]: value === "" ? null : value };
    case "number":
      return { number: value };
    case "checkbox":
      return { checkbox: value };
    case "select":
    case "status":
      return value === null ? { [schema.type]: null } : { [schema.type]: { name: value } };
    case "multi_select":
      return { multi_select: (value as string[]).map((name) => ({ name })) };
    case "date":
      return value === null ? { date: null } : { date: { start: value } };
    case "relation":
      return { relation: (value as string[]).map((id) => ({ id })) };
    default:
      return undefined;
  }
}

async function replaceBody(
  notion: Client,
  pageId: string,
  existingBlockIds: string[],
  newText: string,
): Promise<void> {
  for (const id of existingBlockIds) {
    await notion.blocks.delete({ block_id: id });
  }
  const chunks: string[] = [];
  for (const para of newText.split(/\n{2,}/)) {
    let remaining = para;
    while (remaining.length > 1800) {
      chunks.push(remaining.slice(0, 1800));
      remaining = remaining.slice(1800);
    }
    if (remaining) chunks.push(remaining);
  }
  if (chunks.length === 0) return;
  await notion.blocks.children.append({
    block_id: pageId,
    children: chunks.map((content) => ({
      object: "block",
      type: "paragraph",
      paragraph: { rich_text: [{ type: "text", text: { content } }] },
    })) as never,
  });
}

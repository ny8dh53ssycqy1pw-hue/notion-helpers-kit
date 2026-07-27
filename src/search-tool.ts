/**
 * notionSearchTool — Anthropic tool definition + executor.
 *
 * Lets Claude look up real Notion page UUIDs by querying a specific database.
 * Used by the rewriter when proposing relation updates — Claude asks for the
 * UUID instead of hallucinating one, then the executor returns real results
 * from the Notion API.
 *
 * Usage in caller:
 *
 *   const search = makeNotionSearchTool({ notion, databases: { workers: ... } });
 *   const res = await anthropic.messages.create({
 *     tools: [search.definition],
 *     messages: [...],
 *   });
 *   // when res.stop_reason === "tool_use", call search.execute(input)
 *   // and feed the result back as a tool_result message.
 */

import type { Client } from "@notionhq/client";

export interface NotionSearchToolOpts {
  notion: Client;
  /**
   * Map of friendly database names → Notion data source IDs.
   * The LLM sees the friendly names; we resolve to IDs at execute time.
   * Example: { workers: "uuid", utilities: "uuid" }
   */
  databases: Record<string, string>;
}

export interface NotionSearchInput {
  database: string;
  query: string;
  /** Cap on results returned (default 5). */
  limit?: number;
}

export interface NotionSearchHit {
  id: string;
  title: string;
  sourcePath?: string;
}

export function makeNotionSearchTool(opts: NotionSearchToolOpts) {
  const databaseNames = Object.keys(opts.databases);

  const definition = {
    name: "notion_search",
    description:
      "Find Notion page UUIDs in a specific database by matching against the page title or 'Source path' property. " +
      "Use this whenever you need to reference another Notion page (e.g. building a relation update). " +
      "Returns up to `limit` matches with their real UUIDs — never invent a UUID; always look it up.",
    input_schema: {
      type: "object",
      properties: {
        database: {
          type: "string",
          enum: databaseNames,
          description: `Which database to search. One of: ${databaseNames.join(", ")}.`,
        },
        query: {
          type: "string",
          description: "Title or source path to match (substring is fine).",
        },
        limit: {
          type: "number",
          description: "Max results to return (default 5).",
        },
      },
      required: ["database", "query"],
    },
  } as const;

  async function execute(input: NotionSearchInput): Promise<NotionSearchHit[]> {
    const dsId = opts.databases[input.database];
    if (!dsId) {
      throw new Error(
        `notion_search: unknown database "${input.database}". Known: ${databaseNames.join(", ")}.`,
      );
    }
    const limit = Math.min(input.limit ?? 5, 25);

    // Query the data source. Notion's API supports OR filters on rich_text
    // contains — we search both title and Source path.
    const res = await opts.notion.dataSources.query({
      data_source_id: dsId,
      page_size: limit,
      filter: {
        or: [
          { property: "Name", title: { contains: input.query } },
          { property: "Source path", rich_text: { contains: input.query } },
        ],
      },
    } as never);

    const results = (res as { results: unknown[] }).results;
    return results.map((p) => extractHit(p));
  }

  return { definition, execute };
}

function extractHit(page: unknown): NotionSearchHit {
  const p = page as { id: string; properties: Record<string, unknown> };
  return {
    id: p.id,
    title: plainTextFromTitle(p.properties),
    sourcePath: plainTextFromRichText(p.properties["Source path"]),
  };
}

function plainTextFromTitle(props: Record<string, unknown>): string {
  // Find the title-typed property (its name varies — "Name", "Title", etc.).
  for (const value of Object.values(props)) {
    const v = value as { type?: string; title?: { plain_text: string }[] };
    if (v?.type === "title" && Array.isArray(v.title)) {
      return v.title.map((t) => t.plain_text).join("");
    }
  }
  return "";
}

function plainTextFromRichText(prop: unknown): string | undefined {
  if (!prop) return undefined;
  const v = prop as { rich_text?: { plain_text: string }[] };
  if (!Array.isArray(v.rich_text)) return undefined;
  return v.rich_text.map((t) => t.plain_text).join("");
}

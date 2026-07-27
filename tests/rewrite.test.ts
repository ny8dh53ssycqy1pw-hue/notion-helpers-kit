/**
 * Tests for rewrite.ts focus on the apply/validate path. The LLM call itself
 * requires a real Anthropic API key + network, so we drive end-to-end behavior
 * by stubbing the Anthropic client to return canned tool_use responses.
 *
 * As of v0.2.0, the LLM submits its decision via the `submit_proposal` tool
 * call (not freeform JSON text). Stubs return tool_use content blocks with
 * name="submit_proposal" and the proposal as input.
 */

import { describe, expect, test } from "bun:test";
import type { Client } from "@notionhq/client";
import type Anthropic from "@anthropic-ai/sdk";
import { rewriteRecord } from "../src/rewrite.ts";

interface CapturedNotionCalls {
  updates: Array<{ page_id: string; properties: Record<string, unknown> }>;
  deletes: string[];
  appends: Array<{ block_id: string; children: unknown[] }>;
}

function stubNotion(opts: {
  page: Record<string, unknown>;
  blocks: Array<{ id: string; type: string; paragraph?: { rich_text: { plain_text: string }[] } }>;
}): { client: Client; calls: CapturedNotionCalls } {
  const calls: CapturedNotionCalls = { updates: [], deletes: [], appends: [] };
  const client = {
    pages: {
      retrieve: async () => opts.page,
      update: async (args: { page_id: string; properties: Record<string, unknown> }) => {
        calls.updates.push(args);
        return {};
      },
    },
    blocks: {
      children: {
        list: async () => ({ results: opts.blocks, has_more: false, next_cursor: null }),
        append: async (args: { block_id: string; children: unknown[] }) => {
          calls.appends.push(args);
          return {};
        },
      },
      delete: async ({ block_id }: { block_id: string }) => {
        calls.deletes.push(block_id);
        return {};
      },
    },
  } as unknown as Client;
  return { client, calls };
}

function stubAnthropic(responses: Array<{ stop_reason: string; content: unknown[] }>): Anthropic {
  let i = 0;
  return {
    messages: {
      create: async () => {
        const r = responses[i++];
        return {
          ...r,
          usage: { input_tokens: 1000, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        };
      },
    },
  } as unknown as Anthropic;
}

function submitProposalResponse(input: Record<string, unknown>) {
  return {
    stop_reason: "tool_use",
    content: [
      {
        type: "tool_use",
        id: "tu_submit_1",
        name: "submit_proposal",
        input: {
          property_updates: {},
          title_rename: null,
          body: null,
          reasoning: "",
          ...input,
        },
      },
    ],
  };
}

const baseRecord = {
  id: "page_abc",
  properties: {
    Name: { type: "title", title: [{ plain_text: "writeRunRow" }] },
    Description: { type: "rich_text", rich_text: [{ plain_text: "Old description" }] },
    Status: {
      type: "select",
      select: { name: "Active" },
    },
    "Source path": { type: "rich_text", rich_text: [{ plain_text: "src/run-row.ts" }] },
  },
};

describe("rewriteRecord — apply path", () => {
  test("updates a Description property and writes to Notion", async () => {
    const { client, calls } = stubNotion({
      page: baseRecord,
      blocks: [{ id: "block_1", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Body" }] } }],
    });
    const anthropic = stubAnthropic([
      submitProposalResponse({
        property_updates: { Description: "New description" },
        reasoning: "Description was stale.",
      }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "Utilities describe one helper function.",
      filePath: "src/run-row.ts",
      diff: "+ new behavior",
    });

    expect(result.applied.properties).toEqual(["Description"]);
    expect(result.applied.titleRename).toBeNull();
    expect(result.applied.bodyChanged).toBe(false);
    expect(result.skipped).toEqual([]);
    expect(calls.updates).toHaveLength(1);
    expect(calls.updates[0].properties.Description).toBeDefined();
  });

  test("skips a select property when the proposed value isn't in options", async () => {
    const recordWithOptions = {
      id: "page_abc",
      properties: {
        Name: { type: "title", title: [{ plain_text: "thing" }] },
        Status: {
          type: "select",
          select: { name: "Active", options: [{ name: "Active" }, { name: "Retired" }] },
        },
      },
    };
    const { client, calls } = stubNotion({ page: recordWithOptions, blocks: [] });
    const anthropic = stubAnthropic([
      submitProposalResponse({ property_updates: { Status: "MadeUpValue" } }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
    });

    expect(result.applied.properties).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].field).toBe("Status");
    expect(result.skipped[0].reason).toContain("not a valid option");
    expect(calls.updates).toHaveLength(0);
  });

  test("renames title", async () => {
    const { client, calls } = stubNotion({ page: baseRecord, blocks: [] });
    const anthropic = stubAnthropic([
      submitProposalResponse({ title_rename: "writeRunRowV2" }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/run-row.ts",
      diff: "+",
    });

    expect(result.applied.titleRename).toEqual({ from: "writeRunRow", to: "writeRunRowV2" });
    expect(calls.updates[0].properties.Name).toBeDefined();
  });

  test("rewrites body when proposal.body differs", async () => {
    const { client, calls } = stubNotion({
      page: baseRecord,
      blocks: [{ id: "block_1", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Old body" }] } }],
    });
    const anthropic = stubAnthropic([
      submitProposalResponse({ body: "New body content." }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
    });

    expect(result.applied.bodyChanged).toBe(true);
    expect(calls.deletes).toEqual(["block_1"]);
    expect(calls.appends).toHaveLength(1);
  });

  test("body=null leaves body alone", async () => {
    const { client, calls } = stubNotion({
      page: baseRecord,
      blocks: [{ id: "block_1", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Body" }] } }],
    });
    const anthropic = stubAnthropic([
      submitProposalResponse({ body: null }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
    });

    expect(result.applied.bodyChanged).toBe(false);
    expect(calls.deletes).toEqual([]);
    expect(calls.appends).toHaveLength(0);
  });

  test("rich-body records skip body rewrite even if LLM proposes one", async () => {
    const { client, calls } = stubNotion({
      page: baseRecord,
      blocks: [
        { id: "block_1", type: "heading_1" },
        { id: "block_2", type: "paragraph", paragraph: { rich_text: [{ plain_text: "p" }] } },
      ],
    });
    const anthropic = stubAnthropic([
      submitProposalResponse({ body: "Replacement body." }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
    });

    expect(result.applied.bodyChanged).toBe(false);
    expect(calls.deletes).toEqual([]);
  });

  test("LLM submitting empty proposal leaves everything untouched", async () => {
    const { client, calls } = stubNotion({ page: baseRecord, blocks: [] });
    const anthropic = stubAnthropic([submitProposalResponse({})]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
    });

    expect(result.applied.properties).toEqual([]);
    expect(result.applied.bodyChanged).toBe(false);
    expect(calls.updates).toHaveLength(0);
  });

  test("reminds model to call submit_proposal when it responds with prose", async () => {
    const { client, calls } = stubNotion({ page: baseRecord, blocks: [] });
    // First turn: model responds with prose (no tool calls). Second turn: it
    // remembers and calls submit_proposal.
    const anthropic = stubAnthropic([
      {
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: "The diff adds a new helper but does not affect this record. No updates needed.",
          },
        ],
      },
      submitProposalResponse({ property_updates: { Description: "Refreshed." } }),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
    });

    expect(result.applied.properties).toEqual(["Description"]);
    expect(result.usages).toHaveLength(2);
    expect(calls.updates).toHaveLength(1);
  });

  test("aggregates usage across notion_search + submit_proposal turns", async () => {
    const { client } = stubNotion({ page: baseRecord, blocks: [] });
    const anthropic = stubAnthropic([
      {
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "tu_1", name: "notion_search", input: { database: "workers", query: "x" } },
        ],
      },
      submitProposalResponse({}),
    ]);

    const result = await rewriteRecord({
      notion: client,
      anthropic,
      model: "claude-opus-4-7",
      pageId: "page_abc",
      dbKey: "utility",
      dbConvention: "",
      filePath: "src/x.ts",
      diff: "+",
      searchDatabases: { workers: "ds_workers" },
    });

    expect(result.usages).toHaveLength(2);
  });
});

import { describe, expect, test } from "bun:test";
import { makeNotionSearchTool } from "../src/search-tool.ts";
import type { Client } from "@notionhq/client";

function stubClient(results: unknown[]): {
  client: Client;
  calls: Array<Record<string, unknown>>;
} {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    dataSources: {
      query: async (args: Record<string, unknown>) => {
        calls.push(args);
        return { results };
      },
    },
  } as unknown as Client;
  return { client, calls };
}

describe("makeNotionSearchTool", () => {
  test("tool definition includes database enum from constructor", () => {
    const tool = makeNotionSearchTool({
      notion: {} as Client,
      databases: { workers: "ds_workers", utilities: "ds_utils" },
    });
    expect(tool.definition.name).toBe("notion_search");
    expect(tool.definition.input_schema.properties.database.enum).toEqual([
      "workers",
      "utilities",
    ]);
  });

  test("execute returns hits with id + title + sourcePath", async () => {
    const { client } = stubClient([
      {
        id: "abc-123",
        properties: {
          Name: { type: "title", title: [{ plain_text: "writeRunRow" }] },
          "Source path": { rich_text: [{ plain_text: "src/run-row.ts" }] },
        },
      },
      {
        id: "def-456",
        properties: {
          Name: { type: "title", title: [{ plain_text: "computeCost" }] },
          "Source path": { rich_text: [{ plain_text: "src/cost.ts" }] },
        },
      },
    ]);
    const tool = makeNotionSearchTool({
      notion: client,
      databases: { utilities: "ds_utils" },
    });
    const hits = await tool.execute({ database: "utilities", query: "writeRun" });
    expect(hits).toEqual([
      { id: "abc-123", title: "writeRunRow", sourcePath: "src/run-row.ts" },
      { id: "def-456", title: "computeCost", sourcePath: "src/cost.ts" },
    ]);
  });

  test("execute caps limit at 25", async () => {
    const { client, calls } = stubClient([]);
    const tool = makeNotionSearchTool({
      notion: client,
      databases: { utilities: "ds_utils" },
    });
    await tool.execute({ database: "utilities", query: "x", limit: 1000 });
    expect((calls[0] as { page_size: number }).page_size).toBe(25);
  });

  test("execute throws on unknown database", async () => {
    const tool = makeNotionSearchTool({
      notion: {} as Client,
      databases: { workers: "ds_workers" },
    });
    await expect(
      tool.execute({ database: "nope", query: "anything" }),
    ).rejects.toThrow(/unknown database/);
  });

  test("execute handles no results gracefully", async () => {
    const { client } = stubClient([]);
    const tool = makeNotionSearchTool({
      notion: client,
      databases: { workers: "ds_workers" },
    });
    const hits = await tool.execute({ database: "workers", query: "nothing-matches" });
    expect(hits).toEqual([]);
  });

  test("missing Source path doesn't crash", async () => {
    const { client } = stubClient([
      {
        id: "abc-123",
        properties: {
          Name: { type: "title", title: [{ plain_text: "thing" }] },
        },
      },
    ]);
    const tool = makeNotionSearchTool({
      notion: client,
      databases: { workers: "ds_workers" },
    });
    const hits = await tool.execute({ database: "workers", query: "thing" });
    expect(hits[0].sourcePath).toBeUndefined();
  });
});

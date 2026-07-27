import { describe, expect, test } from "bun:test";
import { toStockholmISO, writeRunRow } from "../src/run-row.ts";
import type { Client } from "@notionhq/client";

// We don't have real Notion access in tests; use a stub client that records
// what got sent. This is the standard pattern for testing API client glue.
function stubClient(): { client: Client; calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    pages: {
      create: async (args: Record<string, unknown>) => {
        calls.push(args);
        return { id: "page_id_stub" };
      },
    },
  } as unknown as Client;
  return { client, calls };
}

describe("writeRunRow", () => {
  test("Anthropic cost fills Tokens used + Cost (USD), leaves Credits used empty", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_123",
      summary: "Synced 3 commits",
      status: "Succeeded",
      startedAt: new Date("2026-05-21T10:00:00Z"),
      finishedAt: new Date("2026-05-21T10:00:30Z"),
      description: "All good.",
      errors: "",
      cost: { kind: "anthropic", tokens: 12500, usd: 0.42 },
    });
    expect(calls).toHaveLength(1);
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    expect(props["Tokens used"]).toEqual({ number: 12500 });
    expect(props["Cost (USD)"]).toEqual({ number: 0.42 });
    expect(props["Credits used"]).toBeUndefined();
  });

  test("Notion cost fills Credits used, leaves Tokens/USD empty", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_456",
      summary: "Hourly calendar sync",
      status: "Succeeded",
      startedAt: new Date("2026-05-21T11:00:00Z"),
      finishedAt: new Date("2026-05-21T11:00:05Z"),
      description: "Synced 47 events.",
      cost: { kind: "notion", credits: 12 },
    });
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    expect(props["Credits used"]).toEqual({ number: 12 });
    expect(props["Tokens used"]).toBeUndefined();
    expect(props["Cost (USD)"]).toBeUndefined();
  });

  test("kind:none leaves all cost fields empty", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_789",
      summary: "Free hello-world worker",
      status: "Succeeded",
      startedAt: new Date(),
      finishedAt: new Date(),
      description: "Did a thing.",
      cost: { kind: "none" },
    });
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    expect(props["Credits used"]).toBeUndefined();
    expect(props["Tokens used"]).toBeUndefined();
    expect(props["Cost (USD)"]).toBeUndefined();
  });

  test("Duration (sec) computed from Started/Finished", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_x",
      summary: "Test duration",
      status: "Succeeded",
      startedAt: new Date("2026-05-21T10:00:00Z"),
      finishedAt: new Date("2026-05-21T10:02:30Z"),
      description: "",
      cost: { kind: "none" },
    });
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    expect(props["Duration (sec)"]).toEqual({ number: 150 });
  });

  test("Trigger and Env default to Automatic/Prod", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_x",
      summary: "Defaults",
      status: "Succeeded",
      startedAt: new Date(),
      finishedAt: new Date(),
      description: "",
      cost: { kind: "none" },
    });
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    expect(props["Trigger"]).toEqual({ select: { name: "Automatic" } });
    expect(props["Env"]).toEqual({ select: { name: "Prod" } });
  });

  test("description longer than 1900 chars gets truncated", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_x",
      summary: "long desc",
      status: "Succeeded",
      startedAt: new Date(),
      finishedAt: new Date(),
      description: "x".repeat(5000),
      cost: { kind: "none" },
    });
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    const descContent =
      (props["Description"] as { rich_text: { text: { content: string } }[] })
        .rich_text[0].text.content;
    expect(descContent.length).toBe(1900);
  });

  test("commitSha is optional and only written when provided", async () => {
    const { client, calls } = stubClient();
    await writeRunRow({
      notion: client,
      runsDataSourceId: "ds_runs",
      workerPageId: "worker_x",
      summary: "with SHA",
      status: "Succeeded",
      startedAt: new Date(),
      finishedAt: new Date(),
      description: "",
      cost: { kind: "none" },
      commitSha: "a1b2c3d",
    });
    const props = (calls[0] as { properties: Record<string, unknown> }).properties;
    expect(props["Commit SHA"]).toBeDefined();
  });
});

describe("toStockholmISO", () => {
  test("formats with Stockholm offset", () => {
    const iso = toStockholmISO(new Date("2026-05-21T10:00:00Z"));
    // In May, Stockholm is +02:00 (summer time). UTC 10:00 → local 12:00.
    expect(iso).toMatch(/^2026-05-21T12:00:00\.\d{3}\+02:00$/);
  });

  test("formats with winter offset", () => {
    const iso = toStockholmISO(new Date("2026-01-15T10:00:00Z"));
    // January = standard time +01:00. UTC 10:00 → local 11:00.
    expect(iso).toMatch(/^2026-01-15T11:00:00\.\d{3}\+01:00$/);
  });
});

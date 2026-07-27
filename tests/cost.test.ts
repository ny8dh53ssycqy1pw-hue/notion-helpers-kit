import { describe, expect, test } from "bun:test";
import { computeAnthropicCost, sumAnthropicUsage } from "../src/cost.ts";

describe("computeAnthropicCost", () => {
  test("Opus 4.7 — pure input + output", () => {
    const r = computeAnthropicCost(
      { input_tokens: 1_000_000, output_tokens: 1_000_000 },
      "claude-opus-4-7",
    );
    expect(r.tokens).toBe(2_000_000);
    // 1M * $15 + 1M * $75 = $90
    expect(r.usd).toBeCloseTo(90, 5);
  });

  test("Opus 4.7 — cache hits get the discount", () => {
    const r = computeAnthropicCost(
      {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 1000,
        cache_read_input_tokens: 5000,
      },
      "claude-opus-4-7",
    );
    // tokens = 100 + 50 + 1000 + 5000 = 6150
    expect(r.tokens).toBe(6150);
    // 100*15 + 50*75 + 1000*18.75 + 5000*1.5 = 1500 + 3750 + 18750 + 7500 = 31500 micro-cents = $0.0315
    expect(r.usd).toBeCloseTo(0.0315, 6);
  });

  test("Sonnet 4.6 — different rate", () => {
    const r = computeAnthropicCost(
      { input_tokens: 1_000_000, output_tokens: 1_000_000 },
      "claude-sonnet-4-6",
    );
    // 1M * $3 + 1M * $15 = $18
    expect(r.usd).toBeCloseTo(18, 5);
  });

  test("missing cache fields default to 0", () => {
    const r = computeAnthropicCost(
      { input_tokens: 1000, output_tokens: 500 },
      "claude-opus-4-7",
    );
    expect(r.tokens).toBe(1500);
  });

  test("throws on unknown model", () => {
    expect(() =>
      computeAnthropicCost({ input_tokens: 100, output_tokens: 50 }, "claude-mystery-9000"),
    ).toThrow("no rate table entry");
  });
});

describe("sumAnthropicUsage", () => {
  test("sums all four fields across calls", () => {
    const summed = sumAnthropicUsage([
      { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 0 },
      { input_tokens: 200, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 50 },
      { input_tokens: 300, output_tokens: 30 },
    ]);
    expect(summed.input_tokens).toBe(600);
    expect(summed.output_tokens).toBe(60);
    expect(summed.cache_creation_input_tokens).toBe(5);
    expect(summed.cache_read_input_tokens).toBe(50);
  });

  test("empty array returns zeros", () => {
    const summed = sumAnthropicUsage([]);
    expect(summed.input_tokens).toBe(0);
    expect(summed.output_tokens).toBe(0);
    expect(summed.cache_creation_input_tokens).toBe(0);
    expect(summed.cache_read_input_tokens).toBe(0);
  });
});

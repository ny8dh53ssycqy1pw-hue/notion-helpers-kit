/**
 * Cost computation for Anthropic API usage.
 *
 * Every Anthropic SDK response includes a `usage` object. We turn that into
 * (a) a single token count and (b) a USD cost, using a per-model rate table.
 *
 * Rates are per 1M tokens, in USD. Source: Anthropic pricing page.
 * Keep ANTHROPIC_RATES in sync when new models ship or rates change.
 */

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface AnthropicRate {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export const ANTHROPIC_RATES: Record<string, AnthropicRate> = {
  // Claude Opus 4.7 — primary model for sync Actions
  "claude-opus-4-7": { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  // Claude Sonnet 4.6
  "claude-sonnet-4-6": { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  // Claude Haiku 4.5
  "claude-haiku-4-5-20251001": { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
};

export interface CostResult {
  tokens: number;
  usd: number;
}

export function computeAnthropicCost(usage: AnthropicUsage, model: string): CostResult {
  const rate = ANTHROPIC_RATES[model];
  if (!rate) {
    throw new Error(
      `computeAnthropicCost: no rate table entry for model "${model}". ` +
        `Add it to ANTHROPIC_RATES in notion-helpers/src/cost.ts.`,
    );
  }
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const tokens = usage.input_tokens + usage.output_tokens + cacheWrite + cacheRead;
  const usd =
    (usage.input_tokens * rate.input +
      usage.output_tokens * rate.output +
      cacheWrite * rate.cacheWrite +
      cacheRead * rate.cacheRead) /
    1_000_000;
  return { tokens, usd };
}

export function sumAnthropicUsage(usages: AnthropicUsage[]): AnthropicUsage {
  return usages.reduce<AnthropicUsage>(
    (acc, u) => ({
      input_tokens: acc.input_tokens + u.input_tokens,
      output_tokens: acc.output_tokens + u.output_tokens,
      cache_creation_input_tokens:
        (acc.cache_creation_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
      cache_read_input_tokens:
        (acc.cache_read_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    }),
    { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  );
}

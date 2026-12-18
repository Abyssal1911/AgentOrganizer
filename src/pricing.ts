export interface Usage {
  input: number;
  cacheRead: number;
  /** Tokens written to the cache. */
  cacheWrite: number;
  output: number;
}

export function zeroUsage(): Usage {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

/** Tokens the model read on a call: its input, cached or not. */
export function contextOf(u: Usage): number {
  return u.input + u.cacheRead + u.cacheWrite;
}

const rate = (input: number, cacheRead: number, cacheWrite: number, output: number): Usage => ({ input, cacheRead, cacheWrite, output });

/**
 * What Copilot charges in USD per million tokens
 * (docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing, read 2026-12-18).
 * A model's long row prices the whole call once its input passes `over` (untested guess: the page
 * gives only the threshold). Where the page lists no cache write, written tokens cost as input.
 * The more specific match comes first.
 */
const OPUS_5_5 = rate(4, 0.2, 5, 20);
const RATES: { match: string; rate: Usage; long?: { over: number; rate: Usage } }[] = [
  { match: 'gpt-6-3-astra', rate: rate(8, 0.4, 10, 40), long: { over: 272000, rate: rate(16, 0.8, 20, 60) } },
  { match: 'gpt-6-2-astra', rate: rate(8, 0.4, 10, 40), long: { over: 272000, rate: rate(16, 0.8, 20, 60) } },
  { match: 'gpt-6-2-sol', rate: rate(2, 0.1, 2.5, 10), long: { over: 272000, rate: rate(4, 0.2, 5, 15) } },
  { match: 'gpt-6-1-terra', rate: rate(1, 0.05, 1.25, 5), long: { over: 272000, rate: rate(2, 0.1, 2.5, 7.5) } },
  { match: 'gpt-6-1-sol', rate: rate(2, 0.1, 2.5, 10), long: { over: 272000, rate: rate(4, 0.2, 5, 15) } },
  { match: 'gpt-6-astra', rate: rate(10, 1, 12.5, 50), long: { over: 272000, rate: rate(20, 2, 25, 75) } },
  { match: 'gpt-6-sol', rate: rate(2, 0.2, 2.5, 10), long: { over: 272000, rate: rate(4, 0.4, 5, 15) } },
  { match: 'gpt-6-luna', rate: rate(0.1, 0.01, 0.125, 0.5), long: { over: 272000, rate: rate(0.2, 0.02, 0.25, 0.75) } },
  { match: 'gpt-5-6-sol', rate: rate(4, 0.4, 5, 20), long: { over: 272000, rate: rate(8, 0.8, 10, 30) } },
  { match: 'gpt-5-6-luna', rate: rate(0.2, 0.02, 0.25, 1.2), long: { over: 200000, rate: rate(0.4, 0.04, 0.5, 1.8) } },
  { match: 'gpt-5-4-nano', rate: rate(0.2, 0.02, 0.2, 1.25) },
  { match: 'gpt-5-3-codex', rate: rate(1.75, 0.175, 1.75, 14) },
  // Not in Copilot's table though VS Code offers it: OpenAI's standard list price (developers.openai.com/api/docs/pricing).
  { match: 'gpt-5-2', rate: rate(1.75, 0.175, 1.75, 14) },
  { match: 'fable-5-2', rate: rate(8, 0.2, 10, 40) },
  { match: 'fable-5', rate: rate(10, 0.25, 12.5, 50) },
  { match: 'opus-5-5', rate: OPUS_5_5 },
  { match: 'opus', rate: rate(5, 0.5, 6.25, 25) },
  { match: 'sonnet-5-5', rate: rate(2, 0.1, 2.5, 10) },
  { match: 'sonnet-5', rate: rate(2, 0.2, 2.5, 10) },
  { match: 'sonnet', rate: rate(3, 0.3, 3.75, 15) },
  { match: 'haiku-5-5', rate: rate(0.1, 0.01, 0.125, 0.5), long: { over: 100000, rate: rate(0.5, 0.05, 0.625, 2.5) } },
  { match: 'haiku', rate: rate(1, 0.1, 1.25, 5) },
];

/** Estimated cost in USD of one call; unknown models are priced as Opus 5.5. */
export function costOf(model: string, u: Usage): number {
  const id = model.replace(/\./g, '-');
  const row = RATES.find(r => id.includes(r.match));
  const p = row?.long && contextOf(u) > row.long.over ? row.long.rate : row?.rate ?? OPUS_5_5;
  return (u.input * p.input + u.cacheRead * p.cacheRead
    + u.cacheWrite * p.cacheWrite + u.output * p.output) / 1e6;
}

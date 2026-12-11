export interface Usage {
  input: number;
  cacheRead: number;
  /** Tokens written to the cache: the 5-minute cache, billed at 1.25x input. */
  cacheWrite: number;
  output: number;
}

export function zeroUsage(): Usage {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

/** Anthropic list prices in USD per million tokens. */
const OPUS_5_5: Usage = { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 };
const RATES: { match: string; rate: Usage }[] = [
  { match: 'fable-5', rate: { input: 10, cacheRead: 0.25, cacheWrite: 12.5, output: 50 } },
  { match: 'opus-5-5', rate: OPUS_5_5 },
  { match: 'opus', rate: { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 } },
  { match: 'sonnet-5-5', rate: { input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 10 } },
  { match: 'sonnet', rate: { input: 3, cacheRead: 0.3, cacheWrite: 3.75, output: 15 } },
  { match: 'haiku-5-5', rate: { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 } },
  { match: 'haiku', rate: { input: 1, cacheRead: 0.1, cacheWrite: 1.25, output: 5 } },
];

/** Estimated cost in USD of one call; unknown models are priced as Opus 5.5. */
export function costOf(model: string, u: Usage): number {
  const id = model.replace(/\./g, '-');
  const rate = RATES.find(r => id.includes(r.match))?.rate ?? OPUS_5_5;
  return (u.input * rate.input + u.cacheRead * rate.cacheRead
    + u.cacheWrite * rate.cacheWrite + u.output * rate.output) / 1e6;
}

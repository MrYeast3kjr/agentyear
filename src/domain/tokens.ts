import type { NormalizedTokens } from "./types.js";

export const EMPTY_TOKENS: NormalizedTokens = Object.freeze({
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
});

export function sumTokens(
  a: NormalizedTokens,
  b: NormalizedTokens,
): NormalizedTokens {
  return {
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
  };
}

/**
 * Total billable/processed tokens across the four mutually exclusive buckets.
 * Excludes `reasoningTokens` because it is a subset of `outputTokens`.
 */
export function totalTokenCount(tokens: NormalizedTokens): number {
  return (
    tokens.uncachedInputTokens +
    tokens.cachedInputTokens +
    tokens.cacheCreationTokens +
    tokens.outputTokens
  );
}

export type {
  ProviderAdapter,
  ProviderScanOptions,
  ProviderScanResult,
} from "./adapters/interface.js";
export {
  aggregateRecap,
  computeStreaks,
  deriveArchetype,
  type AggregateRecapOptions,
  type DeriveArchetypeInput,
  type StreakSummary,
} from "./domain/aggregate.js";
export {
  mergeSessionRecords,
  sessionDedupeKey,
  shouldReplaceSession,
  shouldUpsertLedgerSession,
  type SessionSourceBatch,
  type TaggedSessionRecord,
} from "./domain/dedupe.js";
export {
  formatLocalDay,
  getLocalHour,
  hashWorkspacePath,
  normalizeTokens,
  resolveTargetYear,
  type RawTokenUsage,
} from "./domain/normalize.js";
export { EMPTY_TOKENS, sumTokens, totalTokenCount } from "./domain/tokens.js";
export {
  PROVIDER_IDS,
  type Archetype,
  type ArchetypeId,
  type BehavioralSignals,
  type DateSpan,
  type LongestSessionSummary,
  type ModelSummary,
  type NormalizedSessionRecord,
  type NormalizedTokens,
  type PeakDaySummary,
  type ProviderCoverage,
  type ProviderId,
  type ProviderSummary,
  type RecapReport,
  type RecordOrigin,
  type SourceId,
  type TokenDefinition,
  type ToolUsageSummary,
} from "./domain/types.js";
export {
  DEFAULT_PRICING_SNAPSHOT,
  calculateTokenCost,
  lookupModelRate,
  normalizeModelId,
  priceSessionModels,
  type CostEstimate,
  type ModelRate,
  type PricingSnapshot,
  type ResolvedModelRate,
  type SessionCostResult,
} from "./pricing/pricing.js";

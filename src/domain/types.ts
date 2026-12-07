export const PROVIDER_IDS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export type SourceId = ProviderId | "t3-cache";

export type RecordOrigin = "native" | "ledger" | "t3-cache";

export type TokenDefinition = "anthropic-split" | "openai-inclusive";

/**
 * Normalized token counts where the four primary categories are mutually
 * exclusive, and `reasoningTokens` is a subset of `outputTokens`.
 */
export interface NormalizedTokens {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}

export interface BehavioralSignals {
  readonly toolCalls: Readonly<Record<string, number>>;
  /** Elapsed span retained for v1 ledger compatibility. */
  readonly durationMs: number | null;
  readonly messageCount: number;
  readonly peakLocalHour: number;
}

/**
 * Primary unit of storage and deduplication.
 * Unique key: (hostId, provider, sessionId).
 */
export interface NormalizedSessionRecord {
  readonly schemaVersion: 1;
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly provider: ProviderId;
  readonly source: SourceId;
  readonly sessionId: string;
  readonly workspaceHash: string | null;
  readonly startedAtUtc: string;
  readonly endedAtUtc: string;
  /** Omitted for legacy rows and sessions with fewer than two activity timestamps. */
  readonly activeDurationMs?: number;
  readonly localDay: string;
  readonly primaryModel: string;
  readonly models: Readonly<Record<string, NormalizedTokens>>;
  readonly totals: NormalizedTokens;
  readonly tokenDefinitionApplied: TokenDefinition;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly pricingVersion: string;
  readonly behavior: BehavioralSignals | null;
}

export interface ProviderCoverage {
  readonly provider: ProviderId;
  readonly sources: readonly SourceId[];
  readonly sessionCount: number;
  readonly earliestDay: string | null;
  readonly latestDay: string | null;
  readonly partial: boolean;
  readonly partialReason: string | null;
}

export interface ModelSummary {
  readonly model: string;
  readonly primaryProvider: ProviderId;
  readonly tokens: NormalizedTokens;
  readonly totalTokens: number;
  /** Fraction of the report's output tokens. */
  readonly share: number;
  readonly sessionCount: number;
}

export interface ProviderSummary {
  readonly provider: ProviderId;
  readonly tokens: NormalizedTokens;
  readonly totalTokens: number;
  /** Fraction of the report's output tokens. */
  readonly share: number;
  readonly sessionCount: number;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly coverage: ProviderCoverage;
}

export interface PeakDaySummary {
  readonly localDay: string;
  readonly totalTokens: number;
  readonly outputTokens: number;
  readonly sessionCount: number;
}

export interface LongestSessionSummary {
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly primaryModel: string;
  readonly localDay: string;
  readonly durationMs: number;
  readonly outputTokens: number;
}

export interface ToolUsageSummary {
  readonly name: string;
  readonly calls: number;
}

export type ArchetypeId =
  | "empty-year"
  | "cache-architect"
  | "multi-agent-conductor"
  | "relentless-shipper"
  | "night-owl"
  | "daily-builder";

export interface Archetype {
  readonly id: ArchetypeId;
  readonly title: string;
  readonly note: string;
}

export interface DateSpan {
  readonly earliestDay: string | null;
  readonly latestDay: string | null;
}

export interface RecapReport {
  readonly year: number;
  readonly generatedAtUtc: string;
  readonly hostTimeZone: string;
  readonly dateSpan: DateSpan;
  readonly totals: NormalizedTokens;
  readonly totalTokens: number;
  readonly costUsd: number | null;
  readonly cacheSavingsUsd: number | null;
  readonly unpricedSessionCount: number;
  readonly topUnpricedModels: readonly string[];
  readonly sessionCount: number;
  readonly activeDays: number;
  readonly longestStreakDays: number;
  readonly currentStreakDays: number;
  readonly monthlyTokens: readonly number[];
  readonly monthlyOutputTokens: readonly number[];
  readonly peakMonthIndex: number | null;
  readonly peakDay: PeakDaySummary | null;
  readonly peakLocalHour: number | null;
  readonly longestSession: LongestSessionSummary | null;
  readonly topTools: readonly ToolUsageSummary[];
  readonly topModel: ModelSummary | null;
  readonly models: readonly ModelSummary[];
  readonly providers: readonly ProviderSummary[];
  readonly coverage: readonly ProviderCoverage[];
  readonly archetype: Archetype;
  readonly hasPartialCoverage: boolean;
}

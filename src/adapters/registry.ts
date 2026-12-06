import { mergeSessionRecords, type SessionSourceBatch } from "../domain/dedupe.js";
import type {
  NormalizedSessionRecord,
  ProviderCoverage,
  RecordOrigin,
} from "../domain/types.js";
import { antigravityAdapter } from "./antigravity.js";
import { claudeAdapter } from "./claude.js";
import { codexAdapter } from "./codex.js";
import type { ProviderAdapter } from "./interface.js";
import { opencodeAdapter } from "./opencode.js";
import { t3CacheAdapter } from "./t3Cache.js";

export const DEFAULT_ADAPTERS: readonly ProviderAdapter[] = [
  claudeAdapter,
  codexAdapter,
  opencodeAdapter,
  antigravityAdapter,
  t3CacheAdapter,
];

export interface ScanAllAdaptersOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly sinceUtcMs: number;
  readonly untilUtcMs: number;
  readonly hostId: string;
  readonly hostTimeZone: string;
  readonly adapters?: readonly ProviderAdapter[] | undefined;
  readonly ledgerSessions?: readonly NormalizedSessionRecord[] | undefined;
}

export interface ScanAllAdaptersResult {
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly coverage: readonly ProviderCoverage[];
  readonly warnings: readonly string[];
}

export async function scanAllAdapters(
  options: ScanAllAdaptersOptions,
): Promise<ScanAllAdaptersResult> {
  const adapters = options.adapters ?? DEFAULT_ADAPTERS;
  const batches: SessionSourceBatch[] = [];
  const coverage: ProviderCoverage[] = [];
  const warnings: string[] = [];

  const results = await Promise.all(
    adapters.map(async (adapter) => {
      const roots = await adapter.detectRoots(options.env, options.homeDir);
      if (roots.length === 0) {
        return { adapter, result: null };
      }
      const result = await adapter.scan({
        roots,
        sinceUtcMs: options.sinceUtcMs,
        untilUtcMs: options.untilUtcMs,
        hostId: options.hostId,
        hostTimeZone: options.hostTimeZone,
      });
      return { adapter, result };
    }),
  );

  for (const { adapter, result } of results) {
    if (result === null) {
      continue;
    }
    const origin: RecordOrigin =
      adapter.id === "t3-cache" ? "t3-cache" : "native";
    batches.push({ origin, sessions: result.sessions });
    coverage.push(...result.coverage);
    warnings.push(...result.warnings);
  }

  if (options.ledgerSessions && options.ledgerSessions.length > 0) {
    batches.push({ origin: "ledger", sessions: options.ledgerSessions });
  }

  return {
    sessions: mergeSessionRecords(batches),
    coverage,
    warnings,
  };
}

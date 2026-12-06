import type {
  NormalizedSessionRecord,
  ProviderCoverage,
  ProviderId,
  SourceId,
} from "../domain/types.js";

export interface ProviderScanOptions {
  readonly roots: readonly string[];
  readonly sinceUtcMs: number;
  readonly untilUtcMs: number;
  readonly hostId: string;
  readonly hostTimeZone: string;
}

export interface ProviderScanResult {
  readonly sessions: readonly NormalizedSessionRecord[];
  readonly coverage: readonly ProviderCoverage[];
  readonly warnings: readonly string[];
}

export interface ProviderAdapter {
  readonly id: SourceId;
  readonly providersCovered: readonly ProviderId[];
  detectRoots(
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ): Promise<readonly string[]>;
  scan(options: ProviderScanOptions): Promise<ProviderScanResult>;
}

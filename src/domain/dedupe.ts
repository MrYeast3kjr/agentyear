import type { NormalizedSessionRecord, RecordOrigin } from "./types.js";

const ORIGIN_PRECEDENCE: Readonly<Record<RecordOrigin, number>> = {
  native: 3,
  ledger: 2,
  "t3-cache": 1,
};

export interface SessionSourceBatch {
  readonly origin: RecordOrigin;
  readonly sessions: readonly NormalizedSessionRecord[];
}

export interface TaggedSessionRecord {
  readonly origin: RecordOrigin;
  readonly record: NormalizedSessionRecord;
}

function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function compareIsoTimestamps(a: string, b: string): number {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  const aFinite = Number.isFinite(aMs);
  const bFinite = Number.isFinite(bMs);

  if (aFinite && bFinite) {
    return aMs - bMs;
  }
  if (aFinite !== bFinite) {
    return aFinite ? -1 : 1;
  }
  return compareStrings(a, b);
}

function effectivePrecedence(entry: TaggedSessionRecord): number {
  if (entry.origin === "ledger" && entry.record.source === "t3-cache") {
    return ORIGIN_PRECEDENCE["t3-cache"];
  }
  return ORIGIN_PRECEDENCE[entry.origin];
}

export function sessionDedupeKey(
  record: Pick<NormalizedSessionRecord, "hostId" | "provider" | "sessionId">,
): string {
  return JSON.stringify([record.hostId, record.provider, record.sessionId]);
}

export function shouldReplaceSession(
  existing: TaggedSessionRecord,
  candidate: TaggedSessionRecord,
): boolean {
  const existingPrecedence = effectivePrecedence(existing);
  const candidatePrecedence = effectivePrecedence(candidate);

  if (candidatePrecedence !== existingPrecedence) {
    return candidatePrecedence > existingPrecedence;
  }

  const existingEndMs = Date.parse(existing.record.endedAtUtc);
  const candidateEndMs = Date.parse(candidate.record.endedAtUtc);
  const existingEndValid = Number.isFinite(existingEndMs);
  const candidateEndValid = Number.isFinite(candidateEndMs);

  if (existingEndValid && candidateEndValid) {
    if (candidateEndMs !== existingEndMs) {
      return candidateEndMs > existingEndMs;
    }
  } else if (candidateEndValid !== existingEndValid) {
    return candidateEndValid;
  }

  if (
    candidate.record.totals.outputTokens !== existing.record.totals.outputTokens
  ) {
    return (
      candidate.record.totals.outputTokens > existing.record.totals.outputTokens
    );
  }

  return candidate.record.behavior !== null && existing.record.behavior === null;
}

/**
 * Monotonic ledger-upsert predicate (ARCHITECTURE.md §5): replaces an archived
 * record only when the candidate has equal or higher effective precedence and
 * does not regress `endedAtUtc` or `totals.outputTokens`.
 */
export function shouldUpsertLedgerSession(
  existing: TaggedSessionRecord,
  candidate: TaggedSessionRecord,
): boolean {
  const existingPrecedence = effectivePrecedence(existing);
  const candidatePrecedence = effectivePrecedence(candidate);

  if (candidatePrecedence < existingPrecedence) {
    return false;
  }

  const existingEndMs = Date.parse(existing.record.endedAtUtc);
  const candidateEndMs = Date.parse(candidate.record.endedAtUtc);
  const existingEndValid = Number.isFinite(existingEndMs);
  const candidateEndValid = Number.isFinite(candidateEndMs);
  const existingOutput = existing.record.totals.outputTokens;
  const candidateOutput = candidate.record.totals.outputTokens;

  if (candidatePrecedence > existingPrecedence) {
    // Higher-fidelity source (e.g. native over t3-cache) upgrades the archive,
    // unless a native scan is strictly older or smaller than a native-backed archive.
    if (
      existing.origin === "ledger" &&
      existing.record.source !== "t3-cache" &&
      ((existingEndValid && candidateEndValid && candidateEndMs < existingEndMs) ||
        candidateOutput < existingOutput)
    ) {
      return false;
    }
    return true;
  }

  const isNewerEnd =
    existingEndValid && candidateEndValid
      ? candidateEndMs > existingEndMs
      : candidateEndValid && !existingEndValid;
  const isOlderEnd =
    existingEndValid && candidateEndValid && candidateEndMs < existingEndMs;

  if (isOlderEnd || candidateOutput < existingOutput) {
    return false;
  }

  if (isNewerEnd || candidateOutput > existingOutput) {
    return true;
  }

  return candidate.record.behavior !== null && existing.record.behavior === null;
}

export function mergeSessionRecords(
  batches: readonly SessionSourceBatch[],
): readonly NormalizedSessionRecord[] {
  const merged = new Map<string, TaggedSessionRecord>();

  for (const batch of batches) {
    for (const record of batch.sessions) {
      const key = sessionDedupeKey(record);
      const candidate: TaggedSessionRecord = { origin: batch.origin, record };
      const existing = merged.get(key);

      if (existing === undefined || shouldReplaceSession(existing, candidate)) {
        merged.set(key, candidate);
      }
    }
  }

  return Array.from(merged.values(), (entry) => entry.record).sort((a, b) => {
    const startDiff = compareIsoTimestamps(a.startedAtUtc, b.startedAtUtc);
    if (startDiff !== 0) {
      return startDiff;
    }

    const providerDiff = compareStrings(a.provider, b.provider);
    if (providerDiff !== 0) {
      return providerDiff;
    }

    const sessionDiff = compareStrings(a.sessionId, b.sessionId);
    if (sessionDiff !== 0) {
      return sessionDiff;
    }

    return compareStrings(a.hostId, b.hostId);
  });
}

import { getLocalHour } from "./normalize.js";
import { EMPTY_TOKENS, sumTokens, totalTokenCount } from "./tokens.js";
import type { ActivitySpan, NormalizedSessionRecord, NormalizedTokens, SourceId } from "./types.js";

const SESSION_IDLE_CUTOFF_MS = 30 * 60_000;

export function activitySpansFromTimestamps(timestampsMs: readonly number[]): ActivitySpan[] {
  const spans: ActivitySpan[] = [];
  let start: number | undefined;
  let end = 0;
  for (const time of timestampsMs.toSorted((a, b) => a - b)) {
    if (start === undefined || time - end > SESSION_IDLE_CUTOFF_MS) {
      if (start !== undefined) spans.push([start, end]);
      start = time;
    }
    end = time;
  }
  if (start !== undefined) spans.push([start, end]);
  return spans;
}

export function connectActivitySpans(spans: readonly ActivitySpan[]): ActivitySpan[] {
  const connected: ActivitySpan[] = [];
  for (const span of spans.toSorted(([a], [b]) => a - b)) {
    const previous = connected[connected.length - 1];
    if (previous !== undefined && span[0] - previous[1] <= SESSION_IDLE_CUTOFF_MS) {
      if (span[1] > previous[1]) {
        connected[connected.length - 1] = [previous[0], span[1]];
      }
    } else {
      connected.push(span);
    }
  }
  return connected;
}

export function sumActivitySpans(spans: readonly ActivitySpan[]): number {
  return spans.reduce((duration, [start, end]) => duration + end - start, 0);
}

export function pickPrimaryModel(models: Readonly<Record<string, NormalizedTokens>>): string {
  let bestModel = "unknown";
  let bestTokens = -1;
  for (const [model, tokens] of Object.entries(models)) {
    const count = totalTokenCount(tokens);
    if (count > bestTokens || (count === bestTokens && model < bestModel)) {
      bestModel = model;
      bestTokens = count;
    }
  }
  return bestModel;
}

export function isSessionAncestorId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]+$/.test(value);
}

export function findAncestorIds(id: string, parents: ReadonlyMap<string, string>): string[] {
  const ancestors: string[] = [];
  const seen = new Set([id]);
  let parent = parents.get(id);
  while (parent !== undefined) {
    if (seen.has(parent)) {
      return [];
    }
    seen.add(parent);
    ancestors.push(parent);
    parent = parents.get(parent);
  }
  return ancestors;
}

export function withRunMetadata(
  record: NormalizedSessionRecord,
  other: NormalizedSessionRecord,
): NormalizedSessionRecord {
  const current = record.run?.ancestorIds ?? [];
  const found = other.run?.ancestorIds ?? [];
  const ancestorIds = found.length > current.length && current.every((id, index) => id === found[index])
    ? found : current;
  const withAncestry = ancestorIds === current ? record : { ...record, run: { ...record.run, ancestorIds } };
  return withChildActivity(withAncestry, other.run?.childActivitySpans ?? []);
}

function withChildActivity(record: NormalizedSessionRecord, spans: readonly ActivitySpan[]): NormalizedSessionRecord {
  if (spans.length === 0) return record;
  const previous = record.run?.childActivitySpans ?? [];
  const childActivitySpans = connectActivitySpans([...previous, ...spans]);
  if (childActivitySpans.length === previous.length && childActivitySpans.every(([start, end], index) =>
    previous[index]?.[0] === start && previous[index]?.[1] === end,
  )) return record;
  return { ...record, run: { ...record.run, ancestorIds: record.run?.ancestorIds ?? [], childActivitySpans } };
}

type GroupedSession = NormalizedSessionRecord & { readonly sources: readonly SourceId[] };

function findFamilyAnchor(rootId: string, members: readonly NormalizedSessionRecord[]): NormalizedSessionRecord {
  return members.find((member) => member.sessionId === rootId) ?? members.reduce((first, member) =>
    member.startedAtUtc < first.startedAtUtc ? member : first,
  );
}

function mergeFamily(rootId: string, members: readonly NormalizedSessionRecord[]): GroupedSession {
  const anchor = findFamilyAnchor(rootId, members);
  const sources = [...new Set(members.map((member) => member.source))];
  if (members.length === 1 && anchor.sessionId === rootId && anchor.run?.childActivitySpans === undefined) {
    return { ...anchor, sources };
  }

  const models: Record<string, NormalizedTokens> = Object.create(null);
  const toolCalls: Record<string, number> = Object.create(null);
  let totals = EMPTY_TOKENS;
  let costUsd: number | null = null;
  let cacheSavingsUsd: number | null = null;
  let hasBehavior = false;
  let endedAtUtc = anchor.endedAtUtc;
  let legacyDurationMs: number | undefined;
  let hasDuration = false;
  const activity: ActivitySpan[] = [];
  for (const member of members) {
    totals = sumTokens(totals, member.totals);
    if (member.costUsd !== null) costUsd = (costUsd ?? 0) + member.costUsd;
    if (member.cacheSavingsUsd !== null) cacheSavingsUsd = (cacheSavingsUsd ?? 0) + member.cacheSavingsUsd;
    if (member.endedAtUtc > endedAtUtc) endedAtUtc = member.endedAtUtc;
    for (const [model, tokens] of Object.entries(member.models)) {
      models[model] = sumTokens(models[model] ?? EMPTY_TOKENS, tokens);
    }
    for (const [tool, count] of Object.entries(member.behavior?.toolCalls ?? {})) {
      toolCalls[tool] = (toolCalls[tool] ?? 0) + count;
    }
    hasBehavior ||= member.behavior !== null;
    hasDuration ||= member.activeDurationMs !== undefined;
    if (member.run?.activitySpans !== undefined) {
      for (const span of member.run.activitySpans) activity.push(span);
    } else if (member.activeDurationMs !== undefined) {
      legacyDurationMs = Math.max(legacyDurationMs ?? 0, member.activeDurationMs);
    }
    for (const span of member.run?.childActivitySpans ?? []) {
      activity.push(span);
      hasDuration ||= span[0] < span[1];
      const end = new Date(span[1]).toISOString();
      if (end > endedAtUtc) endedAtUtc = end;
    }
  }
  // Pre-ancestry archives only have a duration total, so use it as a lower bound.
  const activeDurationMs = Math.max(legacyDurationMs ?? 0, sumActivitySpans(connectActivitySpans(activity)));
  const { run: _run, activeDurationMs: _anchorDuration, ...identity } = anchor;
  return {
    ...identity,
    sources,
    sessionId: rootId,
    endedAtUtc,
    ...(hasDuration || activity.length > 1 ? { activeDurationMs } : {}),
    primaryModel: pickPrimaryModel(models),
    models,
    totals,
    costUsd,
    cacheSavingsUsd,
    behavior: hasBehavior ? {
      toolCalls,
      messageCount: anchor.behavior?.messageCount ?? 0,
      peakLocalHour: anchor.behavior?.peakLocalHour ?? getLocalHour(anchor.startedAtUtc, anchor.hostTimeZone),
      durationMs: Date.parse(endedAtUtc) - Date.parse(anchor.startedAtUtc) || null,
    } : null,
  };
}

function collectSessionFamilies(records: readonly NormalizedSessionRecord[], byYear = false) {
  const scopes = new Map<string, { records: NormalizedSessionRecord[]; parents: Map<string, string> }>();
  for (const record of records) {
    const key = JSON.stringify([record.hostId, record.provider, byYear ? record.localDay.slice(0, 4) : null]);
    let scope = scopes.get(key);
    if (scope === undefined) {
      scope = { records: [], parents: new Map() };
      scopes.set(key, scope);
    }
    scope.records.push(record);
    const directParent = record.run?.ancestorIds[0];
    if (directParent !== undefined) scope.parents.set(record.sessionId, directParent);
  }

  const allFamilies: [string, NormalizedSessionRecord[]][] = [];
  for (const { records: scopedRecords, parents } of scopes.values()) {
    for (const record of scopedRecords) {
      const ancestors = record.run?.ancestorIds ?? [];
      for (const [index, ancestor] of ancestors.entries()) {
        const parent = ancestors[index + 1];
        if (parent !== undefined && !parents.has(ancestor)) parents.set(ancestor, parent);
      }
    }
    const families = new Map<string, NormalizedSessionRecord[]>();
    for (const record of scopedRecords) {
      const root = findAncestorIds(record.sessionId, parents).at(-1) ?? record.sessionId;
      const members = families.get(root);
      if (members === undefined) families.set(root, [record]);
      else members.push(record);
    }
    for (const family of families) allFamilies.push(family);
  }
  return allFamilies;
}

function hasUsage(record: NormalizedSessionRecord): boolean {
  return record.run === undefined || totalTokenCount(record.totals) > 0;
}

export function groupSessionRuns(records: readonly NormalizedSessionRecord[]): GroupedSession[] {
  return collectSessionFamilies(records)
    .filter(([, members]) => members.some(hasUsage))
    .map(([root, members]) => mergeFamily(root, members));
}

export function compactSessionRunsForLedger(records: readonly NormalizedSessionRecord[]): NormalizedSessionRecord[] {
  const archived: NormalizedSessionRecord[] = [];
  for (const [root, members] of collectSessionFamilies(records, true)) {
    if (!members.some(hasUsage)) continue;
    const retained: NormalizedSessionRecord[] = [];
    const activity: ActivitySpan[] = [];
    for (const member of members) {
      if (member.sessionId === root || hasUsage(member) ||
          Object.values(member.behavior?.toolCalls ?? {}).some((count) => count > 0)) {
        retained.push(member);
      } else {
        for (const span of member.run?.activitySpans ?? []) activity.push(span);
      }
    }
    const anchor = findFamilyAnchor(root, retained);
    for (const member of retained) archived.push(member === anchor ? withChildActivity(member, activity) : member);
  }
  return archived;
}

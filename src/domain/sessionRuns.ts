import { getLocalHour } from "./normalize.js";
import { EMPTY_TOKENS, sumTokens, totalTokenCount } from "./tokens.js";
import type { ActivitySpan, NormalizedSessionRecord, NormalizedTokens } from "./types.js";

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

export function withMoreAncestry(
  record: NormalizedSessionRecord,
  other: NormalizedSessionRecord,
): NormalizedSessionRecord {
  const current = record.run?.ancestorIds ?? [];
  const found = other.run?.ancestorIds ?? [];
  if (found.length <= current.length || !current.every((id, index) => id === found[index])) {
    return record;
  }
  return { ...record, run: { ...record.run, ancestorIds: found } };
}

function mergeFamily(rootId: string, members: readonly NormalizedSessionRecord[]): NormalizedSessionRecord {
  const root = members.find((member) => member.sessionId === rootId);
  const anchor = root ?? members.reduce((first, member) =>
    member.startedAtUtc < first.startedAtUtc ? member : first,
  );
  if (members.length === 1 && root !== undefined) {
    return root;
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
  }
  // Pre-ancestry archives only have a duration total, so use it as a lower bound.
  const activeDurationMs = Math.max(legacyDurationMs ?? 0, sumActivitySpans(connectActivitySpans(activity)));
  const { run: _run, activeDurationMs: _anchorDuration, ...identity } = anchor;
  return {
    ...identity,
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

export function groupSessionRuns(records: readonly NormalizedSessionRecord[]): NormalizedSessionRecord[] {
  const scopes = new Map<string, { records: NormalizedSessionRecord[]; parents: Map<string, string> }>();
  for (const record of records) {
    const key = JSON.stringify([record.hostId, record.provider]);
    let scope = scopes.get(key);
    if (scope === undefined) {
      scope = { records: [], parents: new Map() };
      scopes.set(key, scope);
    }
    scope.records.push(record);
    const directParent = record.run?.ancestorIds[0];
    if (directParent !== undefined) scope.parents.set(record.sessionId, directParent);
  }

  const sessions: NormalizedSessionRecord[] = [];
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
    for (const [root, members] of families) {
      if (members.some((member) => member.run === undefined || totalTokenCount(member.totals) > 0)) {
        sessions.push(mergeFamily(root, members));
      }
    }
  }
  return sessions;
}

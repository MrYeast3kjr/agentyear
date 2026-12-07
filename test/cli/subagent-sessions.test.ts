import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-subagents-"));
  tempDirs.push(homeDir);
  const codexHome = path.join(homeDir, "codex");
  const openCodeHome = path.join(homeDir, "opencode");
  const agentyearHome = path.join(homeDir, "agentyear");
  const rolloutDir = path.join(codexHome, "sessions");
  await mkdir(rolloutDir, { recursive: true });
  await mkdir(openCodeHome);

  async function run(args: string[]) {
    let output = "";
    expect(await runCli(args, {
      homeDir,
      env: { CODEX_HOME: codexHome, OPENCODE_DATA_DIR: openCodeHome, AGENTYEAR_HOME: agentyearHome },
      hostTimeZone: "UTC",
      now: new Date("2026-12-06T12:00:00Z"),
      stdout: (text) => { output += text; },
      stderr: () => {},
      isTTY: false,
    })).toBe(0);
    return output;
  }
  return {
    codexHome, openCodeHome, agentyearHome, rolloutDir, run,
    recap: async (): Promise<RecapReport> => JSON.parse(await run(["--json"])),
  };
}

function line(timestamp: string, type: string, payload: unknown) {
  return JSON.stringify({ timestamp, type, payload });
}

async function codexRun(input: {
  readonly dir: string;
  readonly id: string;
  readonly parentId?: string;
  readonly source: unknown;
  readonly times: readonly [string, string, ...string[]];
  readonly output: number;
  readonly model: string;
  readonly messageAtStart?: boolean;
}) {
  const [start, firstActivity, ...moreActivity] = input.times;
  await writeFile(path.join(input.dir, `${input.id}.jsonl`), [
    line(start, "session_meta", {
      id: input.id, cwd: "/private/synthetic-repo", model: input.model,
      source: input.source, parent_thread_id: input.parentId,
    }),
    ...(input.messageAtStart ? [line(start, "event_msg", { type: "agent_message" })] : []),
    line(firstActivity, "response_item", { type: "function_call", name: "read_file" }),
    line(firstActivity, "event_msg", { type: "token_count", info: {
      last_token_usage: { input_tokens: 10, output_tokens: input.output },
    } }),
    ...moreActivity.map((time) => line(time, "response_item", { type: "reasoning" })),
  ].join("\n"));
}

it("archives cache usage with native ancestry and reports both sources for a mixed family", async () => {
  const ctx = await fixture();
  const start = "2026-06-12T01:00:00Z";
  await codexRun({
    dir: ctx.rolloutDir, id: "root", model: "gpt-5-codex", output: 100,
    source: "vscode", times: [start, "2026-06-12T01:01:00Z"],
  });
  const child = path.join(ctx.rolloutDir, "child.jsonl");
  await writeFile(child, line(start, "session_meta", { id: "child", parent_thread_id: "root" }));
  const userdata = path.join(path.dirname(ctx.codexHome), ".t3", "userdata");
  await mkdir(userdata, { recursive: true });
  const cache = path.join(userdata, "usage-scan-cache-v18.json");
  await writeFile(cache, JSON.stringify({
    version: 18,
    models: ["gpt-5-codex"],
    sessions: ["child"],
    coveredSince: { codex: Date.parse(start) },
    files: { [child]: { p: "codex", r: [[Date.parse(start), 0, 0, 10, 0, 0, 30, 0]] } },
  }));

  const live = await ctx.recap();
  await ctx.run(["snapshot", "--quiet"]);
  await rm(cache);
  await rm(child);
  expect(await ctx.recap()).toMatchObject({ sessionCount: 1, totals: { outputTokens: 130 } });
  expect(live.providers[0]?.coverage).toMatchObject({
    sources: ["codex", "t3-cache"], partial: true,
  });
});

it("archives only the root row when children supply only ancestry or activity", async () => {
  const ctx = await fixture();
  const start = "2026-06-12T01:00:00Z";
  const root = {
    dir: ctx.rolloutDir, id: "root", model: "gpt-5-codex", output: 100,
    source: "vscode", times: [start, "2026-06-12T01:01:00Z"],
  } as const;
  await codexRun(root);
  const child = (id: string) => line(start, "session_meta", { id, parent_thread_id: "root" });
  await writeFile(path.join(ctx.rolloutDir, "metadata-only.jsonl"), child("metadata-only"));
  await writeFile(path.join(ctx.rolloutDir, "activity-only.jsonl"), [
    child("activity-only"),
    line("2026-06-12T01:03:00Z", "response_item", { type: "reasoning" }),
    line("2026-06-12T01:05:00Z", "response_item", { type: "reasoning" }),
  ].join("\n"));

  const expected = {
    sessionCount: 1, totals: { outputTokens: 100 },
    longestSession: { sessionId: "root", durationMs: 4 * 60_000 },
  };
  expect(await ctx.recap()).toMatchObject(expected);
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const ledger = path.join(ctx.agentyearHome, "ledger", "v1", host, "2026-06.jsonl");
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((row) => JSON.parse(row));
  expect(rows.map((row) => row.sessionId)).toEqual(["root"]);
  await rm(path.join(ctx.rolloutDir, "metadata-only.jsonl"));
  await rm(path.join(ctx.rolloutDir, "activity-only.jsonl"));
  expect(await ctx.recap()).toMatchObject(expected);
  await codexRun({ ...root, output: 101 });
  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(ctx.rolloutDir, "root.jsonl"));
  expect(await ctx.recap()).toMatchObject({ ...expected, totals: { outputTokens: 101 } });
});

it("dedupes old Codex ledger rows before grouping nested subagents and snapshots their ancestry", async () => {
  const ctx = await fixture();
  const root = "root";
  const guardian = "guardian";
  const spawn = "spawn";
  const model = "gpt-5.3-codex";
  const guardianRun = {
    dir: ctx.rolloutDir, id: guardian, model, output: 20,
    times: ["2026-06-12T01:04:00Z", "2026-06-12T01:04:00Z", "2026-06-12T01:55:00Z"],
  } as const;
  const rootRun = {
    dir: ctx.rolloutDir, id: root, model, output: 100, source: "vscode", messageAtStart: true,
    times: ["2026-06-11T23:59:00Z", "2026-06-12T01:00:00Z", "2026-06-12T01:09:00Z"],
  } as const;
  const spawnRun = {
    dir: ctx.rolloutDir, id: spawn, model: "gpt-5-mini", output: 30,
    source: { subagent: { thread_spawn: { parent_thread_id: guardian } } },
    times: ["2026-06-12T01:07:00Z", "2026-06-12T01:07:00Z", "2026-06-12T01:11:00Z"],
  } as const;

  await codexRun({ ...guardianRun, source: "vscode" });
  await ctx.run(["snapshot", "--quiet"]);
  const host = (await readFile(path.join(ctx.agentyearHome, "host-id"), "utf8")).trim();
  const ledger = path.join(ctx.agentyearHome, "ledger", "v1", host, "2026-06.jsonl");
  const legacy = JSON.parse(await readFile(ledger, "utf8"));
  delete legacy.run;
  legacy.costUsd = 12.5;
  legacy.pricingVersion = "old-rates";
  await writeFile(ledger, JSON.stringify(legacy) + "\n");

  await codexRun({ ...guardianRun, parentId: root, source: { subagent: { other: "guardian" } } });
  await codexRun(rootRun);
  await codexRun(spawnRun);

  const grouped = {
    sessionCount: 1,
    totals: { outputTokens: 150 },
    longestSession: { sessionId: root, durationMs: 11 * 60_000, localDay: "2026-06-11" },
    peakActivityHour: 23,
    peakStartHour: 23,
    topTools: [{ name: "read", calls: 3 }],
  };
  const live = await ctx.recap();
  expect(live).toMatchObject(grouped);
  expect(live.providers[0]?.coverage).toMatchObject({
    provider: "codex", sessionCount: 1, earliestDay: "2026-06-11", latestDay: "2026-06-11",
  });
  expect(live.models.map(({ model, tokens }) => [model, tokens.outputTokens])).toEqual([
    [model, 120], ["gpt-5-mini", 30],
  ]);

  await rm(path.join(ctx.rolloutDir, `${root}.jsonl`));
  expect(await ctx.recap()).toMatchObject({
    sessionCount: 1, totals: { outputTokens: 50 }, longestSession: { sessionId: root, durationMs: 7 * 60_000 },
  });
  await codexRun(rootRun);
  await rm(path.join(ctx.rolloutDir, `${guardian}.jsonl`));
  await rm(path.join(ctx.rolloutDir, `${spawn}.jsonl`));
  expect(await ctx.recap()).toMatchObject({ sessionCount: 2, totals: { outputTokens: 120 } });
  await codexRun({ ...guardianRun, parentId: root, source: { subagent: { other: "guardian" } } });
  await codexRun(spawnRun);
  await ctx.run(["snapshot", "--quiet"]);
  await rm(path.join(ctx.rolloutDir, `${root}.jsonl`));
  await rm(path.join(ctx.rolloutDir, `${guardian}.jsonl`));
  expect(await ctx.recap()).toMatchObject(grouped);
  await rm(path.join(ctx.rolloutDir, `${spawn}.jsonl`));
  const archived = await ctx.recap();
  expect(archived).toMatchObject(grouped);
  expect(archived.costUsd).toBeGreaterThan(12.5);
  const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((row) => JSON.parse(row));
  expect(rows.find((row) => row.sessionId === guardian)).toMatchObject({
    costUsd: 12.5, pricingVersion: "old-rates",
  });
  expect(await readFile(ledger, "utf8")).not.toContain("synthetic-repo");
});

it("groups OpenCode SQLite children and legacy JSON children with a missing or out-of-year root", async () => {
  const ctx = await fixture();
  const db = new DatabaseSync(path.join(ctx.openCodeHome, "opencode.db"));
  const start = Date.parse("2026-08-01T08:00:00Z");
  try {
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, time_created INTEGER);
      CREATE TABLE message (session_id TEXT, time_created INTEGER, data TEXT);
    `);
    const session = db.prepare("INSERT INTO session VALUES (?, ?, ?)");
    const message = db.prepare("INSERT INTO message VALUES (?, ?, ?)");
    session.run("sqlite-root", null, start);
    session.run("sqlite-child", "sqlite-root", start + 60_000);
    for (const [id, timestamp, output] of [
      ["sqlite-root", start, 50],
      ["sqlite-child", start + 60_000, 60],
    ] as const) {
      message.run(id, timestamp, JSON.stringify({
        role: "assistant", modelID: "claude-sonnet-4-6",
        time: { created: timestamp, completed: timestamp + 120_000 }, tokens: { output },
      }));
    }
  } finally {
    db.close();
  }
  const sessionDir = path.join(ctx.openCodeHome, "storage", "session");
  const messageDir = path.join(ctx.openCodeHome, "storage", "message");
  await mkdir(sessionDir, { recursive: true });
  await mkdir(messageDir, { recursive: true });
  for (const [id, parentID, timestamp] of [
    ["json-intermediate", "missing-root", Date.parse("2025-12-29T23:50:00Z")],
    ["json-child", "json-intermediate", Date.parse("2026-01-01T08:00:00Z")],
    ["json-sibling", "missing-root", Date.parse("2026-01-01T08:05:00Z")],
  ] as const) {
    await writeFile(path.join(sessionDir, `${id}.json`), JSON.stringify({ id, parentID }));
    await writeFile(path.join(messageDir, `${id}.json`), JSON.stringify({
      sessionID: id, role: "assistant", modelID: "claude-sonnet-4-6",
      time: { created: timestamp, completed: timestamp + 120_000 }, tokens: { output: 10 },
    }));
  }
  const report = await ctx.recap();
  expect(report).toMatchObject({
    sessionCount: 2,
    totals: { outputTokens: 130 },
    longestSession: { sessionId: "missing-root", durationMs: 7 * 60_000 },
  });
  expect(report.providers[0]?.coverage).toMatchObject({
    provider: "opencode", sessionCount: 2, earliestDay: "2026-01-01", latestDay: "2026-08-01",
  });
});

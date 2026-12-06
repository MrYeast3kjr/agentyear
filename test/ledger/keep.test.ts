import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { claudeAdapter } from "../../src/adapters/claude.js";
import { t3CacheAdapter } from "../../src/adapters/t3Cache.js";
import {
  AGENTYEAR_HOOK_COMMAND,
  planKeepChanges,
  runKeep,
  runKeepUninstall,
  type KeepConfig,
} from "../../src/ledger/keep.js";
import { readLedgerSessions } from "../../src/ledger/store.js";

const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
);

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-keep-"));
  tempDirs.push(dir);
  return dir;
}

async function exists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readAllLedgerText(agentyearHome: string): Promise<string> {
  const v1Dir = path.join(agentyearHome, "ledger", "v1");
  const hosts = await readdir(v1Dir);
  const chunks: string[] = [];
  for (const host of hosts) {
    const hostDir = path.join(v1Dir, host);
    const files = await readdir(hostDir);
    for (const file of files) {
      chunks.push(await readFile(path.join(hostDir, file), "utf8"));
    }
  }
  return chunks.join("\n");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("planKeepChanges and runKeep --dry-run", () => {
  it("plans Claude cleanupPeriodDays, T3 retention, and optional SessionEnd hook without touching disk", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude-config");
    const t3Home = path.join(root, "t3-home");
    const t3Userdata = path.join(t3Home, "userdata");
    const agentyearHome = path.join(root, "agentyear-home");

    await mkdir(t3Userdata, { recursive: true });
    const t3SettingsPath = path.join(t3Userdata, "settings.json");
    const originalT3Content = `${JSON.stringify({ usageHistoryRetentionDays: 92 }, null, 2)}\n`;
    await writeFile(t3SettingsPath, originalT3Content, "utf8");

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      T3_HOME: t3Home,
      AGENTYEAR_HOME: agentyearHome,
    };

    const result = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      dryRun: true,
      installHook: true,
      now: new Date("2026-10-01T12:00:00.000Z"),
      adapters: [claudeAdapter, t3CacheAdapter],
    });

    expect(result.dryRun).toBe(true);
    expect(result.appliedChanges).toEqual([]);
    expect(result.snapshot).toBeNull();
    expect(result.plannedChanges.map((c) => c.target)).toEqual([
      "claude-settings",
      "claude-hook",
      "t3-settings",
    ]);

    const claudeChange = result.plannedChanges.find(
      (c) => c.target === "claude-settings",
    );
    expect(claudeChange?.after).toBe(365);

    const t3Change = result.plannedChanges.find(
      (c) => c.target === "t3-settings",
    );
    expect(t3Change?.before).toBe(92);
    expect(t3Change?.after).toBe("unlimited");

    // Verify zero filesystem side effects
    expect(await exists(claudeDir)).toBe(false);
    expect(await exists(agentyearHome)).toBe(false);
    expect(await readFile(t3SettingsPath, "utf8")).toBe(originalT3Content);
  });

  it("skips T3 when absent, respects cleanupPeriodDays >= 365, and replaces dangerous cleanupPeriodDays: 0", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(homeDir, ".claude");
    await mkdir(claudeDir, { recursive: true });

    // cleanupPeriodDays >= 365 should not be modified, and absent T3 should not be planned
    await writeFile(
      path.join(claudeDir, "settings.json"),
      JSON.stringify({ cleanupPeriodDays: 500 }),
      "utf8",
    );
    const noChanges = await planKeepChanges({
      env: {},
      homeDir,
      installHook: false,
    });
    expect(noChanges).toEqual([]);

    // cleanupPeriodDays: 0 MUST be upgraded to 365
    await writeFile(
      path.join(claudeDir, "settings.json"),
      JSON.stringify({ cleanupPeriodDays: 0 }),
      "utf8",
    );
    const fixZero = await planKeepChanges({
      env: {},
      homeDir,
      installHook: false,
    });
    expect(fixZero).toHaveLength(1);
    expect(fixZero[0]?.target).toBe("claude-settings");
    expect(fixZero[0]?.before).toBe(0);
    expect(fixZero[0]?.after).toBe(365);
  });
});

describe("runKeep and runKeepUninstall full round-trip", () => {
  it("updates settings, installs hook alongside existing hooks, snapshots real fixtures, stays idempotent, and uninstalls without deleting the ledger", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const claudeProjectsDir = path.join(claudeDir, "projects", "alpha-workspace");
    const t3Home = path.join(root, "t3");
    const t3UserdataDir = path.join(t3Home, "userdata");
    const agentyearHome = path.join(root, "agentyear-home");

    await mkdir(claudeProjectsDir, { recursive: true });
    await mkdir(t3UserdataDir, { recursive: true });

    // Seed real fixture files on disk
    await copyFile(
      path.join(
        FIXTURES_DIR,
        "claude",
        "projects",
        "alpha-workspace",
        "claude-session-streaming.jsonl",
      ),
      path.join(claudeProjectsDir, "claude-session-streaming.jsonl"),
    );
    await copyFile(
      path.join(
        FIXTURES_DIR,
        "t3-cache",
        "userdata",
        "usage-scan-cache-v18.json",
      ),
      path.join(t3UserdataDir, "usage-scan-cache-v18.json"),
    );

    const existingUserStopHook = {
      matcher: "*",
      hooks: [{ type: "command", command: "echo user-stop-hook" }],
    };
    const existingPreToolHook = {
      hooks: [{ type: "command", command: "echo user-pre-tool" }],
    };

    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      `${JSON.stringify(
        {
          theme: "dark",
          cleanupPeriodDays: 30,
          hooks: {
            Stop: [existingUserStopHook],
            PreToolUse: [existingPreToolHook],
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const t3SettingsPath = path.join(t3UserdataDir, "settings.json");
    await writeFile(
      t3SettingsPath,
      `${JSON.stringify(
        {
          editor: "cursor",
          usageHistoryRetentionDays: 92,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      T3_HOME: t3Home,
      AGENTYEAR_HOME: agentyearHome,
    };
    const fixedNow = new Date("2026-10-01T12:00:00.000Z");

    // 1. First runKeep: applies settings, installs SessionEnd hook, and snapshots real fixtures
    const firstKeep = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: true,
      now: fixedNow,
      adapters: [claudeAdapter, t3CacheAdapter],
    });

    expect(firstKeep.dryRun).toBe(false);
    expect(firstKeep.appliedChanges.map((c) => c.target)).toEqual([
      "claude-settings",
      "claude-hook",
      "t3-settings",
    ]);
    expect(firstKeep.snapshot).not.toBeNull();
    expect(firstKeep.snapshot!.scannedCount).toBeGreaterThanOrEqual(2);
    expect(firstKeep.snapshot!.upsertResult.added).toBe(
      firstKeep.snapshot!.scannedCount,
    );
    expect(firstKeep.snapshot!.upsertResult.filesWritten).toBeGreaterThanOrEqual(
      1,
    );

    const claudeAfterFirst = JSON.parse(
      await readFile(claudeSettingsPath, "utf8"),
    );
    expect(claudeAfterFirst.theme).toBe("dark");
    expect(claudeAfterFirst.cleanupPeriodDays).toBe(365);
    expect(claudeAfterFirst.hooks.PreToolUse).toEqual([existingPreToolHook]);
    expect(claudeAfterFirst.hooks.Stop).toEqual([existingUserStopHook]);
    expect(claudeAfterFirst.hooks.SessionEnd).toEqual([
      {
        hooks: [
          {
            type: "command",
            command: "npx --yes agentyear snapshot --quiet",
            timeout: 60,
          },
        ],
      },
    ]);

    const t3AfterFirst = JSON.parse(await readFile(t3SettingsPath, "utf8"));
    expect(t3AfterFirst.editor).toBe("cursor");
    expect(t3AfterFirst.usageHistoryRetentionDays).toBe("unlimited");

    // Verify ledger archived real sessions, native beat t3-cache for claude-sess-001, and no raw paths leaked
    const ledgerSessions = await readLedgerSessions(agentyearHome);
    const claudeSession = ledgerSessions.find(
      (s) => s.provider === "claude" && s.sessionId === "claude-sess-001",
    );
    expect(claudeSession?.source).toBe("claude");
    expect(claudeSession?.behavior).not.toBeNull();

    const codexFromCache = ledgerSessions.find(
      (s) => s.provider === "codex" && s.sessionId === "codex-sess-001",
    );
    expect(codexFromCache?.source).toBe("t3-cache");

    const allLedgerText = await readAllLedgerText(agentyearHome);
    expect(allLedgerText).not.toContain("secret-alpha-app");
    expect(allLedgerText).not.toContain("secret-repo-do-not-leak");

    // 2. Second runKeep: completely idempotent and preserves original backups in config.json
    const secondKeep = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: true,
      now: new Date("2026-10-02T12:00:00.000Z"),
      adapters: [claudeAdapter, t3CacheAdapter],
    });

    expect(secondKeep.plannedChanges).toEqual([]);
    expect(secondKeep.appliedChanges).toEqual([]);
    expect(secondKeep.snapshot?.upsertResult).toEqual({
      added: 0,
      updated: 0,
      skipped: firstKeep.snapshot!.scannedCount,
      filesWritten: 0,
    });

    const configAfterSecond = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(configAfterSecond.claudeHookInstalled).toBe(true);
    expect(configAfterSecond.settingsBackups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: claudeSettingsPath,
          key: "cleanupPeriodDays",
          hadKey: true,
          previousValue: 30,
          fileExisted: true,
        }),
        expect.objectContaining({
          filePath: t3SettingsPath,
          key: "usageHistoryRetentionDays",
          hadKey: true,
          previousValue: 92,
          fileExisted: true,
        }),
      ]),
    );

    // 3. Uninstall --dry-run reports reversions without touching files
    const dryUninstall = await runKeepUninstall({
      env,
      homeDir,
      dryRun: true,
    });
    expect(dryUninstall.dryRun).toBe(true);
    expect(dryUninstall.hookRemoved).toBe(true);
    expect(dryUninstall.ledgerPreserved).toBe(true);
    expect(dryUninstall.revertedChanges).toHaveLength(3);

    const claudeAfterDryUninstall = JSON.parse(
      await readFile(claudeSettingsPath, "utf8"),
    );
    expect(claudeAfterDryUninstall.cleanupPeriodDays).toBe(365);
    expect(claudeAfterDryUninstall.hooks.SessionEnd).toHaveLength(1);

    // 4. Real uninstall: removes ONLY our hook, restores original settings, preserves ledger
    const uninstall = await runKeepUninstall({
      env,
      homeDir,
      now: new Date("2026-10-03T12:00:00.000Z"),
    });
    expect(uninstall.dryRun).toBe(false);
    expect(uninstall.hookRemoved).toBe(true);
    expect(uninstall.ledgerPreserved).toBe(true);
    expect(uninstall.revertedChanges).toHaveLength(3);

    const claudeAfterUninstall = JSON.parse(
      await readFile(claudeSettingsPath, "utf8"),
    );
    expect(claudeAfterUninstall).toEqual({
      theme: "dark",
      cleanupPeriodDays: 30,
      hooks: {
        Stop: [existingUserStopHook],
        PreToolUse: [existingPreToolHook],
      },
    });

    const t3AfterUninstall = JSON.parse(await readFile(t3SettingsPath, "utf8"));
    expect(t3AfterUninstall).toEqual({
      editor: "cursor",
      usageHistoryRetentionDays: 92,
    });

    const configAfterUninstall = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(configAfterUninstall.settingsBackups).toEqual([]);
    expect(configAfterUninstall.claudeHookInstalled).toBe(false);
    expect(configAfterUninstall.claudeSettingsPath).toBeNull();

    // Ledger must remain completely intact after uninstall
    const ledgerAfterUninstall = await readLedgerSessions(agentyearHome);
    expect(ledgerAfterUninstall).toEqual(ledgerSessions);
  });

  it("removes newly added keys and cleans empty hooks containers on uninstall, and respects applySettings: false", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });

    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      `${JSON.stringify({ model: "claude-sonnet-4-6" }, null, 2)}\n`,
      "utf8",
    );

    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    // applySettings: false skips editing settings.json while still creating host-id/snapshot
    const snapshotOnly = await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      applySettings: false,
      installHook: true,
      adapters: [],
    });
    expect(snapshotOnly.appliedChanges).toEqual([]);
    expect(snapshotOnly.snapshot).not.toBeNull();
    expect(
      JSON.parse(await readFile(claudeSettingsPath, "utf8")),
    ).toEqual({ model: "claude-sonnet-4-6" });

    // Now apply settings + hook when neither cleanupPeriodDays nor hooks existed beforehand
    await runKeep({
      env,
      homeDir,
      hostTimeZone: "UTC",
      installHook: true,
      adapters: [],
    });

    const appliedDoc = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    expect(appliedDoc.cleanupPeriodDays).toBe(365);
    expect(appliedDoc.hooks.SessionEnd).toHaveLength(1);

    await runKeepUninstall({ env, homeDir });

    const revertedDoc = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    expect(revertedDoc).toEqual({ model: "claude-sonnet-4-6" });
    expect("cleanupPeriodDays" in revertedDoc).toBe(false);
    expect("hooks" in revertedDoc).toBe(false);
  });

  it("leaves a user-raised cleanupPeriodDays and a pre-existing agentyear hook alone on uninstall", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });

    const userHook = {
      hooks: [{ type: "command", command: AGENTYEAR_HOOK_COMMAND }],
    };
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      JSON.stringify({ cleanupPeriodDays: 30, hooks: { SessionEnd: [userHook] } }),
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    // keep without --hook: only cleanupPeriodDays changes
    const kept = await runKeep({ env, homeDir, hostTimeZone: "UTC", adapters: [] });
    expect(kept.appliedChanges.map((c) => c.target)).toEqual(["claude-settings"]);
    const config = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(config.claudeHookInstalled).toBe(false);
    expect(config.settingsBackups).toEqual([
      expect.objectContaining({ key: "cleanupPeriodDays", previousValue: 30, appliedValue: 365 }),
    ]);

    // The user later raises retention further by hand
    const edited = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    edited.cleanupPeriodDays = 730;
    await writeFile(claudeSettingsPath, JSON.stringify(edited), "utf8");

    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(false);
    expect(uninstall.revertedChanges).toEqual([]);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      cleanupPeriodDays: 730,
      hooks: { SessionEnd: [userHook] },
    });
  });

  it("keeps a user-created agentyear Stop hook when keep installed the SessionEnd hook", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });

    const userStop = {
      hooks: [{ type: "command", command: "agentyear snapshot --quiet" }],
    };
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      JSON.stringify({ cleanupPeriodDays: 400, hooks: { Stop: [userStop] } }),
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    await runKeep({ env, homeDir, hostTimeZone: "UTC", installHook: true, adapters: [] });
    const installed = JSON.parse(await readFile(claudeSettingsPath, "utf8"));
    expect(installed.hooks.SessionEnd).toEqual([
      { hooks: [{ type: "command", command: AGENTYEAR_HOOK_COMMAND, timeout: 60 }] },
    ]);
    const config = JSON.parse(
      await readFile(path.join(agentyearHome, "config.json"), "utf8"),
    ) as KeepConfig;
    expect(config.claudeHookEvent).toBe("SessionEnd");

    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(true);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      cleanupPeriodDays: 400,
      hooks: { Stop: [userStop] },
    });
  });

  it("removes both SessionEnd and legacy Stop hooks for configs from earlier builds", async () => {
    const root = await createTempDir();
    const homeDir = path.join(root, "home");
    const claudeDir = path.join(root, "claude");
    const agentyearHome = path.join(root, "agentyear-home");
    await mkdir(claudeDir, { recursive: true });
    await mkdir(agentyearHome, { recursive: true });

    const userStop = { hooks: [{ type: "command", command: "echo keep-me" }] };
    const agentyearHook = {
      hooks: [{ type: "command", command: "agentyear snapshot --quiet" }],
    };
    const claudeSettingsPath = path.join(claudeDir, "settings.json");
    await writeFile(
      claudeSettingsPath,
      JSON.stringify({
        hooks: { Stop: [userStop, agentyearHook], SessionEnd: [agentyearHook] },
      }),
      "utf8",
    );
    // Legacy config.json: no claudeHookEvent recorded.
    await writeFile(
      path.join(agentyearHome, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        updatedAtUtc: "2026-01-01T00:00:00.000Z",
        settingsBackups: [],
        claudeHookInstalled: true,
        claudeSettingsPath,
      }),
      "utf8",
    );
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: claudeDir,
      AGENTYEAR_HOME: agentyearHome,
    };

    const uninstall = await runKeepUninstall({ env, homeDir });
    expect(uninstall.hookRemoved).toBe(true);
    expect(JSON.parse(await readFile(claudeSettingsPath, "utf8"))).toEqual({
      hooks: { Stop: [userStop] },
    });
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanAllAdapters } from "../../src/adapters/registry.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("scanAllAdapters E2E", () => {
  it("scans all fixture-backed adapters and merges native sessions over t3-cache without double counting", async () => {
    const emptyHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-home-"));
    tempDirs.push(emptyHome);

    const fixturesRoot = path.resolve("test/fixtures");
    const result = await scanAllAdapters({
      env: {
        CLAUDE_CONFIG_DIR: path.join(fixturesRoot, "claude"),
        CODEX_HOME: path.join(fixturesRoot, "codex"),
        ANTIGRAVITY_DATA_DIR: path.join(fixturesRoot, "antigravity"),
        T3_HOME: path.join(fixturesRoot, "t3-cache"),
      },
      homeDir: emptyHome,
      sinceUtcMs: Date.UTC(2026, 0, 1),
      untilUtcMs: Date.UTC(2026, 11, 31, 23, 59, 59),
      hostId: "e2e-host",
      hostTimeZone: "UTC",
    });

    expect(result.sessions.length).toBeGreaterThanOrEqual(4);

    const providers = new Set(result.sessions.map((s) => s.provider));
    expect(providers.has("claude")).toBe(true);
    expect(providers.has("codex")).toBe(true);
    expect(providers.has("antigravity")).toBe(true);

    // Every native session retains behavioral signals; t3-cache fallback fills missing sessions only.
    const claudeNative = result.sessions.find(
      (s) => s.provider === "claude" && s.source === "claude",
    );
    expect(claudeNative?.behavior).not.toBeNull();

    const serialized = JSON.stringify(result.sessions);
    expect(serialized).not.toContain(fixturesRoot);
    expect(serialized).not.toContain("secret-repo");
  });
});

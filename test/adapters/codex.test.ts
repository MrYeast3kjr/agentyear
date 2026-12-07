import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { codexAdapter } from "../../src/adapters/codex.js";
import { hashWorkspacePath } from "../../src/domain/normalize.js";

const FIXTURE_ROOT = fileURLToPath(
  new URL("../fixtures/codex", import.meta.url),
);
const HOST_ID = "test-host-codex";
const TIME_ZONE = "America/Argentina/Buenos_Aires";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-codex-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("codexAdapter", () => {
  describe("detectRoots", () => {
    it("discovers sessions and archived_sessions under CODEX_HOME", async () => {
      const roots = await codexAdapter.detectRoots(
        { CODEX_HOME: FIXTURE_ROOT },
        "/nonexistent-home",
      );
      expect(roots).toEqual([
        path.join(FIXTURE_ROOT, "sessions"),
        path.join(FIXTURE_ROOT, "archived_sessions"),
      ]);
    });

    it("falls back to base dir if neither subdir exists, and uses <homeDir>/.codex by default", async () => {
      const flatBase = await makeTempDir();
      expect(
        await codexAdapter.detectRoots(
          { CODEX_HOME: flatBase },
          "/nonexistent-home",
        ),
      ).toEqual([flatBase]);

      const fakeHome = await makeTempDir();
      const defaultSessions = path.join(fakeHome, ".codex", "sessions");
      await mkdir(defaultSessions, { recursive: true });
      expect(await codexAdapter.detectRoots({}, fakeHome)).toEqual([
        defaultSessions,
      ]);

      const emptyHome = await makeTempDir();
      expect(await codexAdapter.detectRoots({}, emptyHome)).toEqual([]);
    });
  });

  describe("scan", () => {
    it("deduplicates consecutive token_count events, normalizes openai-inclusive tokens across model switches, hashes cwd, and extracts behavioral signals", async () => {
      const roots = await codexAdapter.detectRoots(
        { CODEX_HOME: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result = await codexAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      });

      expect(result.sessions).toHaveLength(1);
      const session = result.sessions[0]!;

      expect(session.provider).toBe("codex");
      expect(session.source).toBe("codex");
      expect(session.sessionId).toBe("codex-sess-001");
      expect(session.tokenDefinitionApplied).toBe("openai-inclusive");
      expect(session.primaryModel).toBe("gpt-5.3-codex");
      expect(session.localDay).toBe("2026-06-18");
      expect(session.startedAtUtc).toBe("2026-06-18T21:00:00.000Z");
      expect(session.endedAtUtc).toBe("2026-06-18T22:30:00.000Z");

      // OpenAI-inclusive subtracts cached_input_tokens from input_tokens.
      // Turn 1 uses last_token_usage under gpt-5.3-codex; Turn 2 computes delta from total_token_usage under gpt-5-mini.
      expect(session.models).toEqual({
        "gpt-5.3-codex": {
          uncachedInputTokens: 2500,
          cachedInputTokens: 7500,
          cacheCreationTokens: 200,
          outputTokens: 600,
          reasoningTokens: 250,
        },
        "gpt-5-mini": {
          uncachedInputTokens: 1000,
          cachedInputTokens: 3000,
          cacheCreationTokens: 0,
          outputTokens: 300,
          reasoningTokens: 100,
        },
      });

      expect(session.totals).toEqual({
        uncachedInputTokens: 3500,
        cachedInputTokens: 10500,
        cacheCreationTokens: 200,
        outputTokens: 900,
        reasoningTokens: 350,
      });

      expect(session.costUsd).not.toBeNull();
      expect(session.cacheSavingsUsd).not.toBeNull();

      expect(session.activeDurationMs).toBe(1_019_000);
      expect(session.behavior).toEqual({
        toolCalls: {
          exec_command: 2,
          apply_patch: 1,
        },
        durationMs: 5_400_000,
        messageCount: 6,
        peakLocalHour: 19,
      });

      // Workspace path hashing & privacy invariant
      expect(session.workspaceHash).toBe(
        hashWorkspacePath("C:\\Users\\dev\\repos\\secret-codex-project"),
      );
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("secret-codex-project");
      expect(serialized).not.toContain("archived-project");
      expect(serialized).not.toContain("C:\\Users\\dev");

      expect(result.coverage).toEqual([
        {
          provider: "codex",
          sources: ["codex"],
          sessionCount: 1,
          earliestDay: "2026-06-18",
          latestDay: "2026-06-18",
          partial: true,
          partialReason: "Skipped malformed transcript data",
        },
      ]);
      expect(result.warnings.some((w) => w.includes("malformed JSON"))).toBe(
        true,
      );
    });

    it("reads .jsonl and .jsonl.zst fixtures identically", async () => {
      const sourceFixture = path.join(
        FIXTURE_ROOT,
        "sessions",
        "2026",
        "06",
        "rollout-2026-06-18-codex-001.jsonl",
      );
      const rawBytes = await readFile(sourceFixture);
      const compressedBytes = zstdCompressSync(rawBytes);

      const plainDir = await makeTempDir();
      const zstDir = await makeTempDir();
      await writeFile(
        path.join(plainDir, "rollout-2026-06-18-codex-001.jsonl"),
        rawBytes,
      );
      await writeFile(
        path.join(zstDir, "rollout-2026-06-18-codex-001.jsonl.zst"),
        compressedBytes,
      );

      const scanParams = {
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      };

      const plainResult = await codexAdapter.scan({
        ...scanParams,
        roots: [plainDir],
      });
      const zstResult = await codexAdapter.scan({
        ...scanParams,
        roots: [zstDir],
      });

      expect(plainResult.warnings).toEqual([]);
      expect(zstResult.warnings).toEqual([]);
      expect(zstResult.sessions).toEqual(plainResult.sessions);
      expect(zstResult.coverage).toEqual(plainResult.coverage);
    });

    it("filters sessions by time window across archived_sessions", async () => {
      const roots = await codexAdapter.detectRoots(
        { CODEX_HOME: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result2025 = await codexAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2025-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2025-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result2025.sessions).toHaveLength(1);
      const archived = result2025.sessions[0]!;
      expect(archived.sessionId).toBe("codex-archived-2025");
      expect(archived.localDay).toBe("2025-12-10");
      expect(archived.totals).toEqual({
        uncachedInputTokens: 2000,
        cachedInputTokens: 1000,
        cacheCreationTokens: 0,
        outputTokens: 200,
        reasoningTokens: 50,
      });
    });

    it("handles corrupt .jsonl.zst and malformed .jsonl files gracefully via warnings", async () => {
      const tempDir = await makeTempDir();
      await writeFile(
        path.join(tempDir, "corrupt-frame.jsonl.zst"),
        Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xff, 0x00, 0xde, 0xad]),
      );
      await writeFile(
        path.join(tempDir, "bad-lines.jsonl"),
        "{not-json\n",
        "utf8",
      );

      const result = await codexAdapter.scan({
        roots: [tempDir],
        sinceUtcMs: 0,
        untilUtcMs: Date.parse("2030-01-01T00:00:00.000Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toEqual([]);
      expect(result.warnings).toHaveLength(2);
      expect(result.warnings.some((w) => w.includes("decompress"))).toBe(true);
      expect(result.warnings.some((w) => w.includes("malformed JSON"))).toBe(
        true,
      );
      expect(result.coverage[0]?.sessionCount).toBe(0);
    });
  });
});

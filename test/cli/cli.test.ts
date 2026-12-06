import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createFixtureIo(overrides?: {
  readonly now?: Date;
  readonly hostTimeZone?: string;
  readonly isTTY?: boolean;
  readonly openUrl?: (url: string) => void;
  readonly keepAlive?: boolean;
}) {
  const emptyHome = await mkdtemp(path.join(os.tmpdir(), "agentyear-cli-"));
  tempDirs.push(emptyHome);

  const fixturesRoot = path.resolve("test/fixtures");
  let stdoutText = "";
  let stderrText = "";

  return {
    fixturesRoot,
    io: {
      env: {
        CLAUDE_CONFIG_DIR: path.join(fixturesRoot, "claude"),
        CODEX_HOME: path.join(fixturesRoot, "codex"),
        ANTIGRAVITY_DATA_DIR: path.join(fixturesRoot, "antigravity"),
        T3_HOME: path.join(fixturesRoot, "t3-cache"),
      } satisfies NodeJS.ProcessEnv,
      homeDir: emptyHome,
      stdout: (text: string) => {
        stdoutText += text;
      },
      stderr: (text: string) => {
        stderrText += text;
      },
      isTTY: overrides?.isTTY ?? false,
      now: overrides?.now ?? new Date("2026-12-06T12:00:00Z"),
      hostTimeZone: overrides?.hostTimeZone ?? "UTC",
      openUrl: overrides?.openUrl,
      keepAlive: overrides?.keepAlive,
    },
    getStdout: () => stdoutText,
    getStderr: () => stderrText,
  };
}

describe("agentyear CLI E2E", () => {
  it("outputs a valid RecapReport JSON with real totals and zero raw paths for --json --year 2026", async () => {
    const ctx = await createFixtureIo();
    const exitCode = await runCli(["--json", "--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expect(ctx.getStderr()).toBe("");

    const rawOutput = ctx.getStdout();
    const report = JSON.parse(rawOutput) as RecapReport;

    expect(report.year).toBe(2026);
    expect(report.sessionCount).toBeGreaterThanOrEqual(4);
    expect(report.totalTokens).toBeGreaterThan(0);
    expect(report.totals.outputTokens).toBeGreaterThan(0);
    expect(report.providers.length).toBeGreaterThanOrEqual(3);

    const providerIds = new Set(report.providers.map((p) => p.provider));
    expect(providerIds.has("claude")).toBe(true);
    expect(providerIds.has("codex")).toBe(true);
    expect(providerIds.has("antigravity")).toBe(true);

    // Privacy invariants: never leak raw filesystem paths, repo names, or raw hostname.
    expect(rawOutput).not.toContain(ctx.fixturesRoot);
    expect(rawOutput).not.toContain(ctx.io.homeDir);
    expect(rawOutput).not.toContain("secret-repo");
    expect(rawOutput).not.toContain("alpha-workspace");
    expect(rawOutput).not.toContain(os.hostname());
  });

  it("renders terminal summary with Output tokens, Est. API value, coverage, and keep CTA for --no-open --year 2026", async () => {
    const ctx = await createFixtureIo({ isTTY: false });
    const exitCode = await runCli(["--no-open", "--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expect(ctx.getStderr()).toBe("");

    const output = ctx.getStdout();
    expect(output).not.toContain("\u001b[");
    expect(output).toContain("agentyear 2026");
    expect(output).toContain("Output tokens");
    expect(output).toContain("Est. API value");
    expect(output).toContain("Coverage");
    expect(output).toContain("claude");
    expect(output).toContain("codex");
    expect(output).toContain("antigravity");
    expect(output).toContain("npx agentyear keep");
    expect(output).not.toContain(ctx.fixturesRoot);
    expect(output).not.toContain("secret-repo");
  });

  it("defaults to previous calendar year when invoked in January without --year", async () => {
    const ctx = await createFixtureIo({
      now: new Date("2027-01-03T12:00:00Z"),
      hostTimeZone: "UTC",
    });
    const exitCode = await runCli(["--json"], ctx.io);

    expect(exitCode).toBe(0);
    expect(ctx.getStderr()).toBe("");

    const report = JSON.parse(ctx.getStdout()) as RecapReport;
    expect(report.year).toBe(2026);
    expect(report.sessionCount).toBeGreaterThanOrEqual(4);
  });

  it("starts loopback studio server and opens URL when --no-open is not set", async () => {
    const openedUrls: string[] = [];
    const ctx = await createFixtureIo({
      openUrl: (url) => {
        openedUrls.push(url);
      },
      keepAlive: false,
    });

    const exitCode = await runCli(["--year", "2026"], ctx.io);

    expect(exitCode).toBe(0);
    expect(ctx.getStderr()).toBe("");
    expect(openedUrls).toHaveLength(1);
    expect(openedUrls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(ctx.getStdout()).toContain(openedUrls[0]!);
  });

  it("handles --help, --version, and invalid arguments with appropriate exit codes", async () => {
    const helpCtx = await createFixtureIo();
    expect(await runCli(["--help"], helpCtx.io)).toBe(0);
    expect(helpCtx.getStdout()).toContain("Usage: agentyear");
    expect(helpCtx.getStderr()).toBe("");

    const versionCtx = await createFixtureIo();
    expect(await runCli(["--version"], versionCtx.io)).toBe(0);
    expect(versionCtx.getStdout().trim()).toBe("agentyear 0.1.0");
    expect(versionCtx.getStderr()).toBe("");

    const invalidYearCtx = await createFixtureIo();
    expect(await runCli(["--year", "notayear"], invalidYearCtx.io)).toBe(1);
    expect(invalidYearCtx.getStderr()).toContain("Invalid --year");

    const outOfRangeYearCtx = await createFixtureIo();
    expect(await runCli(["--year", "1995"], outOfRangeYearCtx.io)).toBe(1);
    expect(outOfRangeYearCtx.getStderr()).toContain("Invalid --year");

    const unknownFlagCtx = await createFixtureIo();
    expect(await runCli(["--bogus-flag"], unknownFlagCtx.io)).toBe(1);
    expect(unknownFlagCtx.getStderr().length).toBeGreaterThan(0);
  });
});

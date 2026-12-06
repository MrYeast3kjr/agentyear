#!/usr/bin/env node
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { scanAllAdapters } from "./adapters/registry.js";
import { aggregateRecap } from "./domain/aggregate.js";
import { hashWorkspacePath, resolveTargetYear } from "./domain/normalize.js";
import { openBrowser, startStudioServer } from "./studio/server.js";
import { renderTerminalSummary } from "./terminal/render.js";

const CLI_VERSION = "0.1.0";
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;

const USAGE_TEXT = [
  "Usage: agentyear [options]",
  "",
  "Options:",
  "  -y, --year <YYYY>  Target recap year (defaults to previous year in January)",
  "      --json         Print RecapReport JSON to stdout and exit",
  "      --no-open      Print terminal summary without starting browser studio",
  "  -h, --help         Show this help message",
  "  -v, --version      Show version",
  "",
].join("\n");

export interface CliIo {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly isTTY: boolean;
  readonly now?: Date | undefined;
  readonly hostTimeZone?: string | undefined;
  readonly openUrl?: ((url: string) => void) | undefined;
  readonly keepAlive?: boolean | undefined;
}

export interface ParsedCliArgs {
  readonly year: number | undefined;
  readonly json: boolean;
  readonly noOpen: boolean;
  readonly help: boolean;
  readonly version: boolean;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let values: {
    readonly year?: string | undefined;
    readonly json?: boolean | undefined;
    readonly "no-open"?: boolean | undefined;
    readonly help?: boolean | undefined;
    readonly version?: boolean | undefined;
  };

  try {
    const parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        year: { type: "string", short: "y" },
        json: { type: "boolean", default: false },
        "no-open": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
    values = parsed.values;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message);
  }

  let year: number | undefined;
  if (values.year !== undefined) {
    const trimmed = values.year.trim();
    if (!/^\d{4}$/.test(trimmed)) {
      throw new Error(
        `Invalid --year "${values.year}": expected a 4-digit year between ${MIN_YEAR} and ${MAX_YEAR}.`,
      );
    }
    const parsedYear = Number.parseInt(trimmed, 10);
    if (
      !Number.isSafeInteger(parsedYear) ||
      parsedYear < MIN_YEAR ||
      parsedYear > MAX_YEAR
    ) {
      throw new Error(
        `Invalid --year "${values.year}": must be between ${MIN_YEAR} and ${MAX_YEAR}.`,
      );
    }
    year = parsedYear;
  }

  return {
    year,
    json: Boolean(values.json),
    noOpen: Boolean(values["no-open"]),
    help: Boolean(values.help),
    version: Boolean(values.version),
  };
}

function waitForShutdown(serverClosed: Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      resolve();
    };
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
    void serverClosed.then(finish);
  });
}

export async function runCli(
  argv: readonly string[],
  io?: Partial<CliIo>,
): Promise<number> {
  const env = io?.env ?? process.env;
  const homeDir = io?.homeDir ?? os.homedir();
  const stdout =
    io?.stdout ??
    ((text: string) => {
      process.stdout.write(text);
    });
  const stderr =
    io?.stderr ??
    ((text: string) => {
      process.stderr.write(text);
    });
  const isTTY = io?.isTTY ?? Boolean(process.stdout.isTTY);
  const now = io?.now ?? new Date();
  const hostTimeZone =
    io?.hostTimeZone ??
    (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const openUrl = io?.openUrl ?? openBrowser;
  const keepAlive = io?.keepAlive ?? true;

  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`agentyear: ${message}\n`);
    return 1;
  }

  if (parsed.help) {
    stdout(USAGE_TEXT);
    return 0;
  }

  if (parsed.version) {
    stdout(`agentyear ${CLI_VERSION}\n`);
    return 0;
  }

  let targetYear: number;
  try {
    targetYear = resolveTargetYear(now, parsed.year, hostTimeZone);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`agentyear: ${message}\n`);
    return 1;
  }

  const sinceUtcMs = Date.UTC(targetYear - 1, 11, 30);
  const untilUtcMs = Date.UTC(targetYear + 1, 0, 2);
  const hostId = hashWorkspacePath(os.hostname()) ?? "local";

  const scanned = await scanAllAdapters({
    env,
    homeDir,
    sinceUtcMs,
    untilUtcMs,
    hostId,
    hostTimeZone,
  });

  const report = aggregateRecap({
    year: targetYear,
    hostTimeZone,
    sessions: scanned.sessions,
    coverage: scanned.coverage,
    generatedAtUtc: now.toISOString(),
  });

  if (parsed.json) {
    stdout(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  const useColor = isTTY && !env["NO_COLOR"];
  stdout(`${renderTerminalSummary(report, { color: useColor })}\n`);

  if (!parsed.noOpen) {
    let resolveServerClosed!: () => void;
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve;
    });
    const handle = await startStudioServer({
      report,
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
      onClose: resolveServerClosed,
    });
    stdout(`\nStudio running at ${handle.url}\n`);
    openUrl(handle.url);

    if (keepAlive === false) {
      await handle.close();
    } else {
      await waitForShutdown(serverClosed);
      await handle.close();
    }
  }

  return 0;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    if (import.meta.url === pathToFileURL(path.resolve(entry)).href) {
      return true;
    }
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`agentyear: ${message}\n`);
      process.exitCode = 1;
    },
  );
}

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatLocalDay,
  getLocalHour,
  hashWorkspacePath,
  normalizeTokens,
  resolveTargetYear,
} from "../../src/domain/normalize.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("normalizeTokens", () => {
  it("subtracts cached input tokens for openai-inclusive logs", () => {
    expect(
      normalizeTokens(
        {
          inputTokens: 1000,
          cachedInputTokens: 650,
          cacheCreationTokens: 0,
          outputTokens: 300,
          reasoningTokens: 120,
        },
        "openai-inclusive",
      ),
    ).toEqual({
      uncachedInputTokens: 350,
      cachedInputTokens: 650,
      cacheCreationTokens: 0,
      outputTokens: 300,
      reasoningTokens: 120,
    });
  });

  it("clamps cachedInputTokens to inputTokens and uncachedInputTokens to zero for openai-inclusive logs", () => {
    expect(
      normalizeTokens(
        {
          inputTokens: 100,
          cachedInputTokens: 250,
          cacheCreationTokens: 15,
          outputTokens: 80,
          reasoningTokens: 20,
        },
        "openai-inclusive",
      ),
    ).toEqual({
      uncachedInputTokens: 0,
      cachedInputTokens: 100,
      cacheCreationTokens: 15,
      outputTokens: 80,
      reasoningTokens: 20,
    });
  });

  it("keeps input, cache read, and cache creation separate for anthropic-split logs", () => {
    expect(
      normalizeTokens(
        {
          inputTokens: 500,
          cachedInputTokens: 4000,
          cacheCreationTokens: 1200,
          outputTokens: 450,
          reasoningTokens: 100,
        },
        "anthropic-split",
      ),
    ).toEqual({
      uncachedInputTokens: 500,
      cachedInputTokens: 4000,
      cacheCreationTokens: 1200,
      outputTokens: 450,
      reasoningTokens: 100,
    });
  });

  it("clamps reasoningTokens to outputTokens", () => {
    expect(
      normalizeTokens(
        {
          inputTokens: 100,
          outputTokens: 50,
          reasoningTokens: 90,
        },
        "anthropic-split",
      ),
    ).toEqual({
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
      reasoningTokens: 50,
    });

    expect(
      normalizeTokens(
        {
          inputTokens: 100,
          outputTokens: 0,
          reasoningTokens: 40,
        },
        "openai-inclusive",
      ).reasoningTokens,
    ).toBe(0);
  });

  it("sanitizes missing, null, non-finite, negative, and fractional values", () => {
    const normalized = normalizeTokens(
      {
        inputTokens: Number.NaN,
        cachedInputTokens: -25,
        cacheCreationTokens: Number.POSITIVE_INFINITY,
        outputTokens: 42.9,
        reasoningTokens: -0,
      },
      "anthropic-split",
    );

    expect(normalized).toEqual({
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 42,
      reasoningTokens: 0,
    });
    expect(Object.is(normalized.reasoningTokens, -0)).toBe(false);

    expect(
      normalizeTokens(
        {
          inputTokens: null,
          cachedInputTokens: undefined,
          cacheCreationTokens: Number.NEGATIVE_INFINITY,
          outputTokens: null,
          reasoningTokens: 10.7,
        },
        "openai-inclusive",
      ),
    ).toEqual({
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    });
  });
});

describe("hashWorkspacePath", () => {
  it("returns null for null, undefined, empty, or whitespace-only paths", () => {
    expect(hashWorkspacePath(null)).toBeNull();
    expect(hashWorkspacePath(undefined)).toBeNull();
    expect(hashWorkspacePath("")).toBeNull();
    expect(hashWorkspacePath("   \t\n  ")).toBeNull();
  });

  it("normalizes slashes, surrounding whitespace, and trailing slashes before hashing", () => {
    const expected = createHash("sha256")
      .update("C:/Users/Valen/Proyectos/agentyear", "utf8")
      .digest("hex")
      .slice(0, 16);

    const winHash = hashWorkspacePath(
      "  C:\\Users\\Valen\\Proyectos\\agentyear\\  ",
    );
    const posixHash = hashWorkspacePath(
      "C:/Users/Valen/Proyectos/agentyear///",
    );

    const lowerDriveHash = hashWorkspacePath(
      "c:\\Users\\Valen\\Proyectos\\agentyear",
    );

    expect(winHash).toBe(expected);
    expect(posixHash).toBe(expected);
    expect(lowerDriveHash).toBe(expected);
    expect(winHash).toMatch(/^[0-9a-f]{16}$/);
    expect(winHash).not.toContain("agentyear");
  });

  it("preserves the root slash when hashing root paths", () => {
    const expectedRootHash = createHash("sha256")
      .update("/", "utf8")
      .digest("hex")
      .slice(0, 16);

    expect(hashWorkspacePath("/")).toBe(expectedRootHash);
    expect(hashWorkspacePath("///")).toBe(expectedRootHash);
    expect(hashWorkspacePath("  \\  ")).toBe(expectedRootHash);
  });

  it("produces distinct hashes for distinct paths", () => {
    expect(hashWorkspacePath("/work/repo-a")).not.toBe(
      hashWorkspacePath("/work/repo-b"),
    );
  });
});

describe("resolveTargetYear", () => {
  it("returns explicitYear when within 2000..2100", () => {
    const janDate = new Date("2026-01-03T10:00:00Z");
    expect(resolveTargetYear(janDate, 2000)).toBe(2000);
    expect(resolveTargetYear(janDate, 2026)).toBe(2026);
    expect(resolveTargetYear(janDate, 2100)).toBe(2100);
  });

  it("throws RangeError for invalid explicitYear values", () => {
    const now = new Date("2026-06-15T00:00:00Z");
    expect(() => resolveTargetYear(now, 1999)).toThrow(RangeError);
    expect(() => resolveTargetYear(now, 2101)).toThrow(RangeError);
    expect(() => resolveTargetYear(now, 2026.5)).toThrow(RangeError);
    expect(() => resolveTargetYear(now, Number.NaN)).toThrow(RangeError);
    expect(() => resolveTargetYear(now, Number.POSITIVE_INFINITY)).toThrow(
      RangeError,
    );
  });

  it("returns previous year in January and current year in February through December", () => {
    expect(resolveTargetYear(new Date("2026-01-03T12:00:00Z"))).toBe(2025);
    expect(resolveTargetYear(new Date("2026-01-31T23:59:59Z"))).toBe(2025);
    expect(resolveTargetYear(new Date("2026-02-01T00:00:00Z"))).toBe(2026);
    expect(resolveTargetYear(new Date("2026-12-31T23:59:59Z"))).toBe(2026);
  });

  it("evaluates the January cutoff in the supplied time zone", () => {
    const febStartUtc = new Date("2026-02-01T01:30:00Z");
    expect(resolveTargetYear(febStartUtc, undefined, "UTC")).toBe(2026);
    expect(
      resolveTargetYear(
        febStartUtc,
        undefined,
        "America/Argentina/Buenos_Aires",
      ),
    ).toBe(2025);

    const janEndUtc = new Date("2026-01-31T22:00:00Z");
    expect(resolveTargetYear(janEndUtc, undefined, "UTC")).toBe(2025);
    expect(resolveTargetYear(janEndUtc, undefined, "Asia/Tokyo")).toBe(2026);
  });

  it("throws on an invalid Date when explicitYear is omitted", () => {
    expect(() => resolveTargetYear(new Date("not-a-date"))).toThrow(RangeError);
  });
});

describe("formatLocalDay", () => {
  it("formats YYYY-MM-DD in the given time zone for both string and Date inputs", () => {
    const instant = "2026-03-01T02:30:00Z";
    expect(formatLocalDay(instant, "UTC")).toBe("2026-03-01");
    expect(formatLocalDay(new Date(instant), "UTC")).toBe("2026-03-01");
    expect(formatLocalDay(instant, "America/Argentina/Buenos_Aires")).toBe(
      "2026-02-28",
    );
    expect(formatLocalDay("2026-06-15T23:30:00Z", "Asia/Tokyo")).toBe(
      "2026-06-16",
    );
  });

  it("handles DST transition days accurately", () => {
    expect(formatLocalDay("2026-03-08T04:30:00Z", "America/New_York")).toBe(
      "2026-03-07",
    );
    expect(formatLocalDay("2026-03-08T05:00:00Z", "America/New_York")).toBe(
      "2026-03-08",
    );
    expect(formatLocalDay("2026-11-01T03:59:59Z", "America/New_York")).toBe(
      "2026-10-31",
    );
    expect(formatLocalDay("2026-11-01T04:00:00Z", "America/New_York")).toBe(
      "2026-11-01",
    );
  });

  it("throws on invalid date inputs", () => {
    expect(() => formatLocalDay("invalid-date", "UTC")).toThrow(RangeError);
    expect(() => formatLocalDay("", "UTC")).toThrow(RangeError);
    expect(() => formatLocalDay(new Date("invalid"), "UTC")).toThrow(
      RangeError,
    );
  });
});

describe("getLocalHour", () => {
  it("returns local hour 0..23 across midnight and DST transitions", () => {
    expect(getLocalHour("2026-05-10T00:15:00Z", "UTC")).toBe(0);
    expect(
      getLocalHour("2026-05-10T03:00:00Z", "America/Argentina/Buenos_Aires"),
    ).toBe(0);
    expect(
      getLocalHour("2026-05-10T02:59:59Z", "America/Argentina/Buenos_Aires"),
    ).toBe(23);

    // US spring-forward: 01:30 EST -> 03:30 EDT one hour later.
    expect(getLocalHour("2026-03-08T06:30:00Z", "America/New_York")).toBe(1);
    expect(getLocalHour("2026-03-08T07:30:00Z", "America/New_York")).toBe(3);

    // US fall-back: 01:30 occurs twice (EDT then EST).
    expect(getLocalHour("2026-11-01T05:30:00Z", "America/New_York")).toBe(1);
    expect(getLocalHour("2026-11-01T06:30:00Z", "America/New_York")).toBe(1);
    expect(getLocalHour("2026-11-01T07:30:00Z", "America/New_York")).toBe(2);
  });

  it("normalizes Intl hour 24 to 0", () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockReturnValue([
      { type: "hour", value: "24" },
    ]);

    expect(getLocalHour(new Date("2026-05-10T00:00:00Z"), "UTC")).toBe(0);
  });

  it("throws on invalid date inputs", () => {
    expect(() => getLocalHour("bad-date", "UTC")).toThrow(RangeError);
    expect(() => getLocalHour(new Date(Number.NaN), "UTC")).toThrow(RangeError);
  });
});

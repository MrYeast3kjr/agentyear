import { afterEach, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { RecapReport } from "../../src/domain/types.js";
import {
  openBrowser,
  startStudioServer,
  type StudioServerHandle,
} from "../../src/studio/server.js";

const handles: StudioServerHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

function createSampleReport(): RecapReport {
  return aggregateRecap({
    year: 2026,
    hostTimeZone: "UTC",
    generatedAtUtc: "2026-12-06T12:00:00.000Z",
    sessions: [
      {
        schemaVersion: 1,
        hostId: "host-hash-001",
        hostTimeZone: "UTC",
        provider: "claude",
        source: "claude",
        sessionId: "sess-1",
        workspaceHash: "abcd1234ef567890",
        startedAtUtc: "2026-06-15T14:00:00.000Z",
        endedAtUtc: "2026-06-15T14:45:00.000Z",
        localDay: "2026-06-15",
        primaryModel: "claude-sonnet-4-5",
        models: {
          "claude-sonnet-4-5": {
            uncachedInputTokens: 1200,
            cachedInputTokens: 8000,
            cacheCreationTokens: 500,
            outputTokens: 2400,
            reasoningTokens: 0,
          },
        },
        totals: {
          uncachedInputTokens: 1200,
          cachedInputTokens: 8000,
          cacheCreationTokens: 500,
          outputTokens: 2400,
          reasoningTokens: 0,
        },
        tokenDefinitionApplied: "anthropic-split",
        costUsd: 0.42,
        cacheSavingsUsd: 0.18,
        pricingVersion: "litellm-2026-12-06",
        behavior: {
          toolCalls: { Read: 5, Bash: 3 },
          durationMs: 2_700_000,
          messageCount: 12,
          peakLocalHour: 14,
        },
      },
    ],
  });
}

describe("studio loopback server E2E", () => {
  it("serves studio HTML and exact RecapReport JSON on 127.0.0.1 with no-store headers, 404/405 handling, and clean shutdown", async () => {
    const report = createSampleReport();
    const customHtml = "<!doctype html><html><body>agentyear-test-studio</body></html>";
    const handle = await startStudioServer({
      report,
      templateHtml: customHtml,
    });
    handles.push(handle);

    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(handle.port).toBeGreaterThan(0);
    expect(handle.url).toBe(`http://127.0.0.1:${handle.port}`);

    const rootRes = await fetch(`${handle.url}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(rootRes.headers.get("cache-control")).toBe("no-store");
    expect(await rootRes.text()).toBe(customHtml);

    const indexRes = await fetch(`${handle.url}/index.html`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(indexRes.headers.get("cache-control")).toBe("no-store");
    expect(await indexRes.text()).toBe(customHtml);

    const apiRes = await fetch(`${handle.url}/api/recap.json`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(apiRes.headers.get("cache-control")).toBe("no-store");
    const payload = (await apiRes.json()) as RecapReport;
    expect(payload).toEqual(report);

    const missingRes = await fetch(`${handle.url}/missing`);
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(missingRes.headers.get("cache-control")).toBe("no-store");
    expect(await missingRes.json()).toEqual({ error: "Not Found" });

    const methodRes = await fetch(`${handle.url}/api/recap.json`, {
      method: "POST",
    });
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(methodRes.headers.get("cache-control")).toBe("no-store");
    expect(methodRes.headers.get("allow")).toBe("GET");
    expect(await methodRes.json()).toEqual({ error: "Method Not Allowed" });

    await handle.close();
    // Subsequent close calls remain idempotent.
    await handle.close();

    await expect(fetch(`${handle.url}/api/recap.json`)).rejects.toThrow();
  });

  it("closes automatically after idleTimeoutMs expires", async () => {
    const report = createSampleReport();
    const handle = await startStudioServer({
      report,
      idleTimeoutMs: 75,
      templateHtml: "<!doctype html><title>idle-test</title>",
    });
    handles.push(handle);

    const firstRes = await fetch(`${handle.url}/api/recap.json`);
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    await new Promise((resolve) => setTimeout(resolve, 200));

    await expect(fetch(`${handle.url}/api/recap.json`)).rejects.toThrow();
  });

  it("refuses to launch non-loopback URLs in openBrowser", () => {
    expect(() => openBrowser("https://example.com")).toThrow(/127\.0\.0\.1/);
    expect(() => openBrowser("http://0.0.0.0:3000")).toThrow(/127\.0\.0\.1/);
    expect(() => openBrowser("http://127.0.0.1:3000 & calc")).toThrow(
      /Invalid studio URL/,
    );
  });
});

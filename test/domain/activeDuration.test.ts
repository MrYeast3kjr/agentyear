import { describe, expect, it } from "vitest";
import { computeActiveDurationMs } from "../../src/adapters/shared.js";

describe("computeActiveDurationMs", () => {
  it("sorts activity and includes a 30-minute gap, but skips a gap 1 ms longer", () => {
    const minute = 60_000;
    expect(
      computeActiveDurationMs([
        65 * minute + 1,
        30 * minute,
        0,
        60 * minute + 1,
        30 * minute,
      ]),
    ).toBe(35 * minute);
  });

  it("has no duration estimate from a single timestamp", () => {
    expect(computeActiveDurationMs([60_000])).toBeUndefined();
  });
});

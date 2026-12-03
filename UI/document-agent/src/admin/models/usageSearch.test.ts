// src/admin/models/usageSearch.test.ts
import { describe, expect, it } from "vitest";
import type { UsageRow } from "../../utils/api/models";
import { monthLabel, monthOptions, parseUsageSearch, toUsageParams, usageTotals } from "./usageSearch";

const NOW = new Date("2026-02-15T12:00:00Z");

describe("monthOptions", () => {
  it("uses UTC months", () => {
    expect(monthOptions(new Date("2026-03-01T00:30:00+01:00"))[0]).toBe("2026-02");
  });

  it("lists this month and the 11 before it, across the year change", () => {
    const months = monthOptions(NOW);
    expect(months).toHaveLength(12);
    expect(months.slice(0, 3)).toEqual(["2026-02", "2026-01", "2025-12"]);
    expect(months[11]).toBe("2025-03");
  });

  it("labels months in Spanish", () => {
    expect(monthLabel("2025-11")).toMatch(/noviembre.*2025/i);
  });
});

describe("usage search", () => {
  it("defaults to this month grouped by model", () => {
    expect(parseUsageSearch(new URLSearchParams(""), NOW)).toEqual({ month: "2026-02", groupBy: "model" });
    expect(parseUsageSearch(new URLSearchParams("month=2020-01&group_by=nope"), NOW)).toEqual({
      month: "2026-02",
      groupBy: "model",
    });
  });

  it("round-trips valid values, leaving defaults out", () => {
    const search = parseUsageSearch(new URLSearchParams("month=2025-12&group_by=user_id"), NOW);
    expect(search).toEqual({ month: "2025-12", groupBy: "user_id" });
    expect(toUsageParams(search, NOW)).toEqual({ month: "2025-12", group_by: "user_id" });
    expect(toUsageParams({ month: "2026-02", groupBy: "model" }, NOW)).toEqual({});
  });
});

describe("usageTotals", () => {
  const row = (overrides: Partial<UsageRow>): UsageRow => ({
    calls: 0,
    errors: 0,
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: 0,
    unpriced_calls: 0,
    ...overrides,
  });

  it("adds up calls, errors, cost and unpriced calls", () => {
    expect(
      usageTotals([
        row({ calls: 10, errors: 1, cost_usd: 1.5 }),
        row({ calls: 5, errors: 0, cost_usd: 0.25, unpriced_calls: 2 }),
      ]),
    ).toEqual({ calls: 15, errors: 1, cost: 1.75, unpriced: 2 });
    expect(usageTotals([])).toEqual({ calls: 0, errors: 0, cost: 0, unpriced: 0 });
  });
});

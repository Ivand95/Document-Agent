// src/admin/models/usageSearch.ts
import type { UsageGroup, UsageRow } from "../../utils/api/models";
import { USAGE_GROUPS } from "./modelLabels";

/** "YYYY-MM" in UTC, like the backend's month */
const monthKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;

/** This month and the 11 before it, newest first. */
export const monthOptions = (now: Date = new Date()): string[] =>
  Array.from({ length: 12 }, (_, i) => monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));

const MONTH_FORMAT = new Intl.DateTimeFormat("es-DO", { month: "long", year: "numeric", timeZone: "UTC" });

export const monthLabel = (month: string) => MONTH_FORMAT.format(new Date(`${month}-01T00:00:00Z`));

export interface UsageSearch {
  month: string;
  groupBy: UsageGroup;
}

export const parseUsageSearch = (params: URLSearchParams, now: Date = new Date()): UsageSearch => {
  const options = monthOptions(now);
  const month = params.get("month");
  return {
    month: month && options.includes(month) ? month : options[0],
    groupBy: USAGE_GROUPS.find((g) => g.id === params.get("group_by"))?.id ?? "model",
  };
};

export const toUsageParams = (search: UsageSearch, now: Date = new Date()): Record<string, string> => {
  const params: Record<string, string> = {};
  if (search.month !== monthOptions(now)[0]) params.month = search.month;
  if (search.groupBy !== "model") params.group_by = search.groupBy;
  return params;
};

export interface UsageTotals {
  calls: number;
  errors: number;
  cost: number;
  unpriced: number;
}

export const usageTotals = (rows: readonly UsageRow[]): UsageTotals =>
  rows.reduce<UsageTotals>(
    (total, row) => ({
      calls: total.calls + row.calls,
      errors: total.errors + row.errors,
      cost: total.cost + row.cost_usd,
      unpriced: total.unpriced + row.unpriced_calls,
    }),
    { calls: 0, errors: 0, cost: 0, unpriced: 0 },
  );

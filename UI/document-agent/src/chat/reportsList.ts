// src/chat/reportsList.ts
import type { SavedReport } from "../utils/api/reports";
import type { ReportFile } from "./chatTypes";

const DAY = 86_400_000;

/** The open conversation's reports, and the rest (both in the list's order, newest first) */
export const splitReports = (reports: SavedReport[], conversationId: string | null) =>
  conversationId
    ? {
        here: reports.filter((r) => r.conversation_id === conversationId),
        others: reports.filter((r) => r.conversation_id !== conversationId),
      }
    : { here: [] as SavedReport[], others: reports };

export const formatTag = (report: Pick<SavedReport, "extension">) => report.extension.toUpperCase();

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Whole calendar days until the date (negative: past); null for an invalid date */
const daysLeft = (expiresAt: string, now: Date): number | null => {
  const expires = new Date(expiresAt);
  if (Number.isNaN(expires.getTime())) return null;
  return Math.round((startOfDay(expires) - startOfDay(now)) / DAY);
};

/** How long until it expires, always: "hoy", "mañana", "en N días", "caducado" ("—" for an invalid date) */
export const timeLeftText = (expiresAt: string, now: Date = new Date()): string => {
  const days = daysLeft(expiresAt, now);
  if (days === null) return "—";
  if (days < 0) return "caducado";
  if (days === 0) return "hoy";
  return days === 1 ? "mañana" : `en ${days} días`;
};

/** "caduca hoy / mañana / en N días" when 3 calendar days or fewer are left; else null */
export const expiryText = (expiresAt: string, now: Date = new Date()): string | null => {
  const days = daysLeft(expiresAt, now);
  if (days === null || days > 3) return null;
  return days <= 0 ? "caduca hoy" : `caduca ${timeLeftText(expiresAt, now)}`;
};

/** "2026-11-01" is a local date (not UTC midnight); a full timestamp is read as is */
const parseDate = (value: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);

const month = (d: Date) => d.toLocaleDateString("es-ES", { month: "short" }).replace(".", "");

/** "1–30 nov" within a month, "28 oct – 3 nov" across months; null without a valid period */
export const periodText = (period: { since: string; until: string } | null): string | null => {
  if (!period) return null;
  const since = parseDate(period.since);
  const until = parseDate(period.until);
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) return null;
  const sameMonth = since.getFullYear() === until.getFullYear() && since.getMonth() === until.getMonth();
  return sameMonth
    ? `${since.getDate()}–${until.getDate()} ${month(until)}`
    : `${since.getDate()} ${month(since)} – ${until.getDate()} ${month(until)}`;
};

/** The card's source lines: "key · period", each once, at most 2, plus how many more */
export const sourceLines = (sources: SavedReport["sources"]): { lines: string[]; more: number } => {
  const lines = [
    ...new Set(
      sources.map((s) => {
        const period = periodText(s.period);
        return period ? `${s.capability_key} · ${period}` : s.capability_key;
      }),
    ),
  ];
  return { lines: lines.slice(0, 2), more: Math.max(0, lines.length - 2) };
};

/** The saved file's name: the title without characters files can't hold, and its extension */
export const reportFileName = (report: Pick<SavedReport, "title" | "extension">): string => {
  const base = report.title.replace(/[\\/:*?"<>|]+/g, "-").trim().slice(0, 80) || "informe";
  return `${base}.${report.extension}`;
};

/** What the download component needs */
export const toReportFile = (report: SavedReport): ReportFile => ({
  file_id: report.id,
  filename: reportFileName(report),
  format: report.format,
  url: report.url,
});

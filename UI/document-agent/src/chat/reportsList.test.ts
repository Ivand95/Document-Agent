import { describe, expect, it } from "vitest";
import type { SavedReport } from "../utils/api/reports";
import {
  expiryText,
  formatTag,
  periodText,
  reportFileName,
  sourceLines,
  splitReports,
  timeLeftText,
  toReportFile,
} from "./reportsList";

const report = (id: string, conversation_id: string | null, extra: Partial<SavedReport> = {}): SavedReport => ({
  id,
  title: `Informe ${id}`,
  format: "xlsx",
  extension: "xlsx",
  size_bytes: 1000,
  sources: [],
  created_at: "2026-12-04T10:00:00Z",
  expires_at: "2027-01-03T10:00:00Z",
  url: `/reports/${id}/download`,
  conversation_id,
  ...extra,
});

describe("splitReports", () => {
  it("puts the open conversation's reports first, keeping the order", () => {
    const list = [report("a", "c1"), report("b", null), report("c", "c2"), report("d", "c1")];
    const { here, others } = splitReports(list, "c1");
    expect(here.map((r) => r.id)).toEqual(["a", "d"]);
    expect(others.map((r) => r.id)).toEqual(["b", "c"]);
  });

  it("has no conversation section without a conversation", () => {
    const list = [report("a", "c1"), report("b", null)];
    expect(splitReports(list, null)).toEqual({ here: [], others: list });
  });
});

describe("formatTag", () => {
  it("is the extension in capitals", () => {
    expect(formatTag(report("a", null))).toBe("XLSX");
    expect(formatTag(report("a", null, { format: "csv", extension: "zip" }))).toBe("ZIP");
  });
});

describe("expiryText", () => {
  const now = new Date(2026, 11, 4, 18, 0);
  it("is null with more than 3 days left", () => {
    expect(expiryText(new Date(2026, 11, 8, 9, 0).toISOString(), now)).toBeNull();
  });

  it("counts calendar days", () => {
    expect(expiryText(new Date(2026, 11, 7, 9, 0).toISOString(), now)).toBe("caduca en 3 días");
    expect(expiryText(new Date(2026, 11, 5, 1, 0).toISOString(), now)).toBe("caduca mañana");
    expect(expiryText(new Date(2026, 11, 4, 23, 0).toISOString(), now)).toBe("caduca hoy");
  });

  it("is null for an invalid date", () => {
    expect(expiryText("nope", now)).toBeNull();
  });
});

describe("periodText", () => {
  it("shortens a period within one month", () => {
    expect(periodText({ since: "2026-11-01", until: "2026-11-30" })).toBe("1–30 nov");
  });

  it("names both months across months", () => {
    expect(periodText({ since: "2026-10-28", until: "2026-11-03" })).toBe("28 oct – 3 nov");
  });

  it("is null without a valid period", () => {
    expect(periodText(null)).toBeNull();
    expect(periodText({ since: "x", until: "y" })).toBeNull();
  });
});

describe("sourceLines", () => {
  const nov = { since: "2026-11-01", until: "2026-11-30" };
  it("lists unique sources, at most 2, and counts the rest", () => {
    expect(
      sourceLines([
        { capability_key: "meta_ads", operation: "insights", period: nov },
        { capability_key: "meta_ads", operation: "campaigns", period: nov },
        { capability_key: "ghl", operation: "contacts", period: null },
        { capability_key: "sheets", operation: "read", period: null },
      ]),
    ).toEqual({ lines: ["meta_ads · 1–30 nov", "ghl"], more: 1 });
    expect(sourceLines([])).toEqual({ lines: [], more: 0 });
  });
});

describe("reportFileName / toReportFile", () => {
  it("names the download after the title, without characters files can't hold", () => {
    expect(reportFileName(report("a", null, { title: 'Campañas: "nov" / dic' }))).toBe("Campañas- -nov- - dic.xlsx");
    expect(reportFileName(report("a", null, { title: "", extension: "pdf" }))).toBe("informe.pdf");
  });

  it("makes the download component's file", () => {
    expect(toReportFile(report("a", null))).toEqual({
      file_id: "a",
      filename: "Informe a.xlsx",
      format: "xlsx",
      url: "/reports/a/download",
    });
  });
});

describe("timeLeftText", () => {
  const now = new Date(2026, 11, 4, 18, 0);
  it("always says how long is left", () => {
    expect(timeLeftText(new Date(2027, 0, 3, 9, 0).toISOString(), now)).toBe("en 30 días");
    expect(timeLeftText(new Date(2026, 11, 6, 9, 0).toISOString(), now)).toBe("en 2 días");
    expect(timeLeftText(new Date(2026, 11, 5, 1, 0).toISOString(), now)).toBe("mañana");
    expect(timeLeftText(new Date(2026, 11, 4, 23, 0).toISOString(), now)).toBe("hoy");
  });

  it("says when it already expired, and is a dash for an invalid date", () => {
    expect(timeLeftText(new Date(2026, 11, 3, 9, 0).toISOString(), now)).toBe("caducado");
    expect(timeLeftText("nope", now)).toBe("—");
  });
});

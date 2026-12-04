import { describe, expect, it } from "vitest";
import { filesBadgeCount, generatedFiles, pendingSummary, readPanelPref, writePanelPref, PANEL_PREF_KEY } from "./filesPanelRules";

const p = (status: "uploading" | "ready" | "sent" | "error") => ({ status });

describe("pendingSummary", () => {
  it("is null without pending files", () => {
    expect(pendingSummary([])).toBeNull();
  });

  it("puts errors first, then uploads, then files waiting to be sent", () => {
    expect(pendingSummary([p("error"), p("uploading")])).toEqual({ tone: "error", text: "⚠ 1 archivo no se pudo adjuntar" });
    expect(pendingSummary([p("error"), p("error")])).toEqual({ tone: "error", text: "⚠ 2 archivos no se pudieron adjuntar" });
    expect(pendingSummary([p("uploading"), p("ready")])).toEqual({ tone: "busy", text: "⏳ Subiendo 1 archivo…" });
    expect(pendingSummary([p("uploading"), p("uploading")])).toEqual({ tone: "busy", text: "⏳ Subiendo 2 archivos…" });
    expect(pendingSummary([p("ready")])).toEqual({
      tone: "info",
      text: "📎 1 archivo se añadirá a la conversación al enviar",
    });
    expect(pendingSummary([p("ready"), p("sent")])).toEqual({
      tone: "info",
      text: "📎 2 archivos se añadirán a la conversación al enviar",
    });
  });
});

describe("generatedFiles", () => {
  const file = (id: string) => ({ file_id: id, filename: `${id}.xlsx`, format: "xlsx", url: `/f/${id}` });
  const report = (f: ReturnType<typeof file> | null) => ({ unverified: [], file: f, format: null, skill: null });
  it("lists the files newest first without duplicates", () => {
    expect(
      generatedFiles([{ report: report(file("a")) }, {}, { report: report(null) }, { report: report(file("b")) }, { report: report(file("a")) }]),
    ).toEqual([file("a"), file("b")]);
  });
});

describe("filesBadgeCount", () => {
  it("counts files, pending files without errors and generated files", () => {
    expect(filesBadgeCount(2, [p("ready"), p("error"), p("uploading")], 0)).toBe(4);
    expect(filesBadgeCount(0, [], 3)).toBe(3);
  });
});

describe("panel preference", () => {
  it("defaults to open and remembers closing", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    expect(readPanelPref(storage)).toBe(true);
    writePanelPref(storage, false);
    expect(data.get(PANEL_PREF_KEY)).toBe("closed");
    expect(readPanelPref(storage)).toBe(false);
    writePanelPref(storage, true);
    expect(readPanelPref(storage)).toBe(true);
  });

  it("survives a storage that throws or is missing", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readPanelPref(broken)).toBe(true);
    expect(() => writePanelPref(broken, false)).not.toThrow();
    expect(readPanelPref(null)).toBe(true);
  });
});

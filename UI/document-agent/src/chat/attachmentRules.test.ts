import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  acceptAttr,
  checkBatch,
  checkFile,
  countKinds,
  extensionOf,
  fileWarnings,
  formatBytes,
  kindOf,
  pastedName,
} from "./attachmentRules";

const MB = 1024 * 1024;

describe("extensionOf / kindOf", () => {
  it("reads the extension in lower case", () => {
    expect(extensionOf("Informe.PDF")).toBe(".pdf");
    expect(extensionOf("a.b.docx")).toBe(".docx");
    expect(extensionOf("README")).toBe("");
    expect(extensionOf(".env")).toBe("");
  });

  it("tells images from documents", () => {
    expect(kindOf("foto.JPG")).toBe("image");
    expect(kindOf("captura.png")).toBe("image");
    expect(kindOf("x.jpeg")).toBe("image");
    expect(kindOf("contrato.pdf")).toBe("document");
    expect(kindOf("sin-extension")).toBe("document");
  });
});

describe("checkFile", () => {
  it("accepts a supported file within its size", () => {
    expect(checkFile({ name: "a.pdf", size: 10 * MB }, DEFAULT_LIMITS)).toBeNull();
    expect(checkFile({ name: "a.png", size: 5 * MB }, DEFAULT_LIMITS)).toBeNull();
  });

  it("refuses an unsupported type", () => {
    expect(checkFile({ name: "virus.exe", size: 10 }, DEFAULT_LIMITS)).toBe("Tipo de archivo no admitido.");
    expect(checkFile({ name: "sin-extension", size: 10 }, DEFAULT_LIMITS)).toBe("Tipo de archivo no admitido.");
  });

  it("refuses a file over its limit (images have a smaller one)", () => {
    expect(checkFile({ name: "a.pdf", size: 10 * MB + 1 }, DEFAULT_LIMITS)).toBe("Supera el máximo de 10 MB.");
    expect(checkFile({ name: "a.jpg", size: 5 * MB + 1 }, DEFAULT_LIMITS)).toBe("Supera el máximo de 5 MB.");
  });
});

describe("countKinds / checkBatch", () => {
  const TOO_MANY = "La conversación ya tiene el máximo de archivos (5, de ellos 3 imágenes).";

  it("counts files and images", () => {
    expect(countKinds(["document", "image", "image"])).toEqual({ files: 3, images: 2 });
  });

  it("accumulates the per-conversation limits over the batch", () => {
    const files = [
      { name: "a.pdf", size: 1 },
      { name: "b.exe", size: 1 },
      { name: "c.pdf", size: 1 },
      { name: "d.pdf", size: 1 },
    ];
    expect(checkBatch(files, DEFAULT_LIMITS, { files: 3, images: 0 })).toEqual([
      null,
      "Tipo de archivo no admitido.",
      null,
      TOO_MANY,
    ]);
  });

  it("limits images separately", () => {
    const files = [
      { name: "a.png", size: 1 },
      { name: "b.png", size: 1 },
      { name: "c.pdf", size: 1 },
    ];
    expect(checkBatch(files, DEFAULT_LIMITS, { files: 2, images: 2 })).toEqual([null, TOO_MANY, null]);
  });
});

describe("formatBytes", () => {
  it("uses KB below a megabyte and MB above", () => {
    expect(formatBytes(100)).toBe("1 KB");
    expect(formatBytes(850 * 1024)).toBe("850 KB");
    expect(formatBytes(2.4 * MB)).toBe("2,4 MB");
  });
});

describe("fileWarnings", () => {
  it("explains a cut file and removed pieces", () => {
    expect(fileWarnings({ truncated: false, removed_sections: 0 })).toEqual([]);
    expect(fileWarnings({ truncated: true, removed_sections: 2 })).toEqual([
      "Es muy largo: solo se usa la primera parte.",
      "Se quitaron 2 fragmentos con instrucciones dirigidas al modelo.",
    ]);
    expect(fileWarnings({ truncated: false, removed_sections: 1 })).toEqual([
      "Se quitó 1 fragmento con instrucciones dirigidas al modelo.",
    ]);
  });
});

describe("pastedName", () => {
  const now = new Date(2026, 11, 3, 10, 42, 7);
  it("keeps a real file name", () => {
    expect(pastedName({ name: "contrato.pdf", type: "application/pdf" }, now)).toBe("contrato.pdf");
  });

  it("names a pasted screenshot after the time", () => {
    expect(pastedName({ name: "image.png", type: "image/png" }, now)).toBe("imagen-10-42-07.png");
    expect(pastedName({ name: "", type: "image/jpeg" }, now)).toBe("imagen-10-42-07.jpg");
  });

  it("suffixes several images pasted at once", () => {
    const png = { name: "image.png", type: "image/png" };
    expect([1, 2, 3].map((i) => pastedName(png, now, i))).toEqual([
      "imagen-10-42-07.png",
      "imagen-10-42-07-2.png",
      "imagen-10-42-07-3.png",
    ]);
  });
});

describe("acceptAttr", () => {
  it("lists the extensions for the file input", () => {
    expect(acceptAttr({ ...DEFAULT_LIMITS, extensions: [".pdf", ".png"] })).toBe(".pdf,.png");
  });
});

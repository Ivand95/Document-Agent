// src/utils/api/codeTools.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import {
  approveVersion,
  getCodeToolVersion,
  getCodeToolVersions,
  listCodeTools,
  rejectVersion,
  retestVersion,
  rollbackCodeTool,
  uploadCodeTool,
} from "./codeTools";

afterEach(() => {
  vi.restoreAllMocks();
});

const auth = { headers: { Authorization: "Bearer tok" } };

describe("code tools api", () => {
  const calls: [string, "get" | "post", () => unknown, unknown[]][] = [
    ["listCodeTools", "get", () => listCodeTools("tok"), ["/admin/code-tools", { ...auth, signal: undefined }]],
    ["getCodeToolVersions", "get", () => getCodeToolVersions("tok", "c1"), ["/admin/code-tools/c1/versions", { ...auth, signal: undefined }]],
    ["getCodeToolVersion", "get", () => getCodeToolVersion("tok", "v1"), ["/admin/code-tools/versions/v1", { ...auth, signal: undefined }]],
    ["retestVersion", "post", () => retestVersion("tok", "v1"), ["/admin/code-tools/versions/v1/test", {}, auth]],
    ["approveVersion", "post", () => approveVersion("tok", "v1", "ok"), ["/admin/code-tools/versions/v1/approve", { note: "ok" }, auth]],
    ["rejectVersion", "post", () => rejectVersion("tok", "v1", null), ["/admin/code-tools/versions/v1/reject", { note: null }, auth]],
    ["rollbackCodeTool", "post", () => rollbackCodeTool("tok", "c1", 2), ["/admin/code-tools/c1/rollback", { version: 2 }, auth]],
  ];
  it.each(calls)("%s hits the right endpoint", async (_name, method, call, expected) => {
    const spy = vi.spyOn(http, method).mockResolvedValue({ data: {} });
    await call();
    expect(spy).toHaveBeenCalledWith(...expected);
  });

  it("uploads the zip itself as application/zip", async () => {
    const spy = vi.spyOn(http, "post").mockResolvedValue({ data: {} });
    const file = new Blob(["PK"], { type: "application/zip" });
    await uploadCodeTool("tok", file);
    expect(spy).toHaveBeenCalledWith("/admin/code-tools/upload", file, {
      headers: { Authorization: "Bearer tok", "Content-Type": "application/zip" },
    });
  });
});

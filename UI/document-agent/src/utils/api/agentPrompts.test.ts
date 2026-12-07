// src/utils/api/agentPrompts.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import {
  activateAgentPromptVersion,
  createAgentPromptVersion,
  getAgentPromptVersions,
  isPromptAgent,
  listAgentPrompts,
  previewAgentPromptVersion,
  tryAgentPromptVersion,
} from "./agentPrompts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agent prompts api", () => {
  const auth = { headers: { Authorization: "Bearer tok" } };
  const body = { instructions: "x".repeat(20), role_addenda: {}, starter_prompts: [], notes: null, activate: false };
  const calls: [string, "get" | "post", () => unknown, unknown[]][] = [
    ["listAgentPrompts", "get", () => listAgentPrompts("tok"), ["/admin/agent-prompts", { ...auth, signal: undefined }]],
    [
      "getAgentPromptVersions",
      "get",
      () => getAgentPromptVersions("tok", "documents"),
      ["/admin/agent-prompts/documents", { ...auth, signal: undefined }],
    ],
    [
      "createAgentPromptVersion",
      "post",
      () => createAgentPromptVersion("tok", "reports", body),
      ["/admin/agent-prompts/reports/versions", body, auth],
    ],
    [
      "activateAgentPromptVersion",
      "post",
      () => activateAgentPromptVersion("tok", "v1"),
      ["/admin/agent-prompts/versions/v1/activate", {}, auth],
    ],
    [
      "tryAgentPromptVersion",
      "post",
      () => tryAgentPromptVersion("tok", "v1", "hola"),
      ["/admin/agent-prompts/versions/v1/try", { message: "hola" }, auth],
    ],
  ];
  it.each(calls)("%s hits the right endpoint", async (_name, method, call, expected) => {
    const spy = vi.spyOn(http, method).mockResolvedValue({ data: {} });
    await call();
    expect(spy).toHaveBeenCalledWith(...expected);
  });

  it("repeats roles in the preview query", async () => {
    const get = vi.spyOn(http, "get").mockResolvedValue({ data: {} });
    await previewAgentPromptVersion("tok", "v1", ["a", "b"]);
    expect(get).toHaveBeenCalledWith("/admin/agent-prompts/versions/v1/preview", {
      ...auth,
      params: { roles: ["a", "b"] },
      paramsSerializer: { indexes: null },
      signal: undefined,
    });
  });

  it("recognises agent keys", () => {
    expect(isPromptAgent("audio")).toBe(true);
    expect(isPromptAgent("nope")).toBe(false);
  });
});

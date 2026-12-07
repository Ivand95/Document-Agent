// src/utils/api/agentModels.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import { deleteAgentDefault, listAgentDefaults, setAgentDefault } from "./agentModels";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agent models api", () => {
  const auth = { headers: { Authorization: "Bearer tok" } };
  const calls: [string, "get" | "put" | "delete", () => unknown, unknown[]][] = [
    ["listAgentDefaults", "get", () => listAgentDefaults("tok"), ["/admin/agent-models", { ...auth, signal: undefined }]],
    [
      "setAgentDefault (department)",
      "put",
      () => setAgentDefault("tok", { agent: "documents", model: "openai:gpt-5", department: "Ventas" }),
      ["/admin/agent-models", { agent: "documents", model: "openai:gpt-5", department: "Ventas" }, auth],
    ],
    [
      "setAgentDefault (role)",
      "put",
      () => setAgentDefault("tok", { agent: "reports", model: "openai:gpt-5", role_id: "r1" }),
      ["/admin/agent-models", { agent: "reports", model: "openai:gpt-5", role_id: "r1" }, auth],
    ],
    ["deleteAgentDefault", "delete", () => deleteAgentDefault("tok", "d1"), ["/admin/agent-models/d1", auth]],
  ];
  it.each(calls)("%s hits the right endpoint", async (_name, method, call, expected) => {
    const spy = vi.spyOn(http, method).mockResolvedValue({ data: {} });
    await call();
    expect(spy).toHaveBeenCalledWith(...expected);
  });
});

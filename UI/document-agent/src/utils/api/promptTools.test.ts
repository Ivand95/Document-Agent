// src/utils/api/promptTools.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import {
  createPromptTool,
  deletePromptTool,
  getPromptTool,
  listPromptToolModels,
  listPromptTools,
  testPromptTool,
  updatePromptTool,
} from "./promptTools";

afterEach(() => {
  vi.restoreAllMocks();
});

const auth = { headers: { Authorization: "Bearer tok" } };
const config = { model: "openai:gpt-4o-mini", template: "{{ text }}", max_input_chars: 20000, max_tokens: 1000, timeout_seconds: 60 };
const create = {
  key: "resumen",
  name: "Resumen",
  description: "",
  data_class: "internal" as const,
  config,
  input_schema: { type: "object", properties: {}, additionalProperties: false },
};

describe("prompt tools api", () => {
  const calls: [string, "get" | "post" | "patch" | "delete", () => unknown, unknown[]][] = [
    ["listPromptTools", "get", () => listPromptTools("tok"), ["/admin/prompt-tools", { ...auth, signal: undefined }]],
    ["listPromptToolModels", "get", () => listPromptToolModels("tok"), ["/admin/prompt-tools/models", { ...auth, signal: undefined }]],
    ["getPromptTool", "get", () => getPromptTool("tok", "t1"), ["/admin/prompt-tools/t1", { ...auth, signal: undefined }]],
    ["createPromptTool", "post", () => createPromptTool("tok", create), ["/admin/prompt-tools", create, auth]],
    ["updatePromptTool", "patch", () => updatePromptTool("tok", "t1", { enabled: true }), ["/admin/prompt-tools/t1", { enabled: true }, auth]],
    [
      "testPromptTool",
      "post",
      () => testPromptTool("tok", "t1", { args: { text: "hola" }, data_class: "public" }),
      ["/admin/prompt-tools/t1/test", { args: { text: "hola" }, data_class: "public" }, auth],
    ],
    ["deletePromptTool", "delete", () => deletePromptTool("tok", "t1"), ["/admin/prompt-tools/t1", auth]],
  ];
  it.each(calls)("%s hits the right endpoint", async (_name, method, call, expected) => {
    const spy = vi.spyOn(http, method).mockResolvedValue({ data: {} });
    await call();
    expect(spy).toHaveBeenCalledWith(...expected);
  });
});

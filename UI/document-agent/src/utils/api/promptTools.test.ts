// src/utils/api/promptTools.test.ts
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import type { LlmModel } from "./models";
import {
  createPromptTool,
  deletePromptTool,
  getPromptTool,
  isMissingEndpoint,
  listPromptToolModels,
  listPromptTools,
  testPromptTool,
  toPromptToolModel,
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

const httpError = (status: number) =>
  new AxiosError("x", "ERR", undefined, undefined, {
    status,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: {},
  });

describe("isMissingEndpoint", () => {
  it("is true for 404 and 422 (today /models falls into /{capability_id})", () => {
    expect(isMissingEndpoint(httpError(404))).toBe(true);
    expect(isMissingEndpoint(httpError(422))).toBe(true);
  });

  it("is false for other errors", () => {
    expect(isMissingEndpoint(httpError(403))).toBe(false);
    expect(isMissingEndpoint(httpError(500))).toBe(false);
    expect(isMissingEndpoint(new Error("x"))).toBe(false);
  });
});

describe("toPromptToolModel", () => {
  it("keeps what the editor needs, with the model id when there is no name", () => {
    const model = {
      ref: "openrouter:a/b",
      model_id: "a/b",
      name: "",
      provider: "openrouter",
      max_data_class: "internal",
      supports_json_schema: false,
    } as LlmModel;
    expect(toPromptToolModel(model)).toEqual({
      ref: "openrouter:a/b",
      name: "a/b",
      provider: "openrouter",
      max_data_class: "internal",
      supports_json_schema: false,
    });
  });
});

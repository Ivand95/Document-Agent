// src/utils/api/models.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import {
  MAX_QUERY,
  checkProvider,
  clearProviderKey,
  createModel,
  discoverModels,
  getModel,
  getUsage,
  listModels,
  listProviders,
  modelsParams,
  setProviderKey,
  updateModel,
  deleteModel,
  updateProvider,
} from "./models";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("models api", () => {
  it("caps the search text at the backend's max length", () => {
    expect(MAX_QUERY).toBe(100);
    const params = modelsParams({ provider: null, enabled: null, q: "a".repeat(150), limit: 50, offset: 0 });
    expect(String(params.q)).toHaveLength(100);
  });

  const auth = { headers: { Authorization: "Bearer tok" } };
  const calls: [string, "get" | "post" | "put" | "patch" | "delete", () => unknown, unknown[]][] = [
    ["listProviders", "get", () => listProviders("tok"), ["/admin/models/providers", { ...auth, signal: undefined }]],
    ["clearProviderKey", "delete", () => clearProviderKey("tok", "openrouter"), ["/admin/models/providers/openrouter/key", auth]],
    ["checkProvider", "post", () => checkProvider("tok", "openrouter"), ["/admin/models/providers/openrouter/check", {}, auth]],
    ["discoverModels", "post", () => discoverModels("tok", "openrouter"), ["/admin/models/providers/openrouter/discover", {}, auth]],
    ["getModel", "get", () => getModel("tok", "m1"), ["/admin/models/m1", { ...auth, signal: undefined }]],
    [
      "createModel",
      "post",
      () => createModel("tok", { provider: "openai", model_id: "x", name: "X", price_in: null, price_out: null, supports_tools: true, supports_json_schema: true, supports_vision: true, context_length: null }),
      ["/admin/models", { provider: "openai", model_id: "x", name: "X", price_in: null, price_out: null, supports_tools: true, supports_json_schema: true, supports_vision: true, context_length: null }, auth],
    ],
    ["updateModel", "patch", () => updateModel("tok", "m1", { enabled: true }), ["/admin/models/m1", { enabled: true }, auth]],
    ["deleteModel", "delete", () => deleteModel("tok", "m1"), ["/admin/models/m1", auth]],
  ];
  it.each(calls)("%s hits the right endpoint", async (_name, method, call, expected) => {
    const spy = vi.spyOn(http, method).mockResolvedValue({ data: {} });
    await call();
    expect(spy).toHaveBeenCalledWith(...expected);
  });

  it("sends only the filters that are set", () => {
    expect(modelsParams({ provider: null, enabled: null, q: "  ", limit: 50, offset: 0 })).toEqual({ limit: 50, offset: 0 });
    expect(modelsParams({ provider: "openrouter", enabled: false, q: " gpt ", limit: 50, offset: 100 })).toEqual({
      limit: 50,
      offset: 100,
      provider: "openrouter",
      enabled: false,
      q: "gpt",
    });
  });

  it("lists models with those params", async () => {
    const get = vi.spyOn(http, "get").mockResolvedValue({ data: { total: 0, models: [] } });
    await listModels("tok", { provider: "openai", enabled: true, q: "", limit: 50, offset: 0 });
    expect(get).toHaveBeenCalledWith("/admin/models", {
      headers: { Authorization: "Bearer tok" },
      params: { limit: 50, offset: 0, provider: "openai", enabled: true },
      signal: undefined,
    });
  });

  it("puts the provider key in {api_key}", async () => {
    const put = vi.spyOn(http, "put").mockResolvedValue({ data: {} });
    await setProviderKey("tok", "openrouter", "sk-or-12345678");
    expect(put).toHaveBeenCalledWith(
      "/admin/models/providers/openrouter/key",
      { api_key: "sk-or-12345678" },
      { headers: { Authorization: "Bearer tok" } },
    );
  });

  it("patches a provider's enabled flag", async () => {
    const patch = vi.spyOn(http, "patch").mockResolvedValue({ data: {} });
    await updateProvider("tok", "openrouter", true);
    expect(patch).toHaveBeenCalledWith(
      "/admin/models/providers/openrouter",
      { enabled: true },
      { headers: { Authorization: "Bearer tok" } },
    );
  });

  it("asks for a month's usage grouped by one field", async () => {
    const get = vi.spyOn(http, "get").mockResolvedValue({ data: { month: "2026-11", group_by: "model", rows: [] } });
    await getUsage("tok", "2026-11", "user_id");
    expect(get).toHaveBeenCalledWith("/admin/models/usage", {
      headers: { Authorization: "Bearer tok" },
      params: { month: "2026-11", group_by: "user_id" },
      signal: undefined,
    });
  });
});

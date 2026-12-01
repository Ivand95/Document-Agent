// src/admin/models/modelsSearch.test.ts
import { describe, expect, it } from "vitest";
import { PAGE_SIZE, parseModelsSearch, toModelsQuery, toSearchParams } from "./modelsSearch";

describe("models list search", () => {
  it("reads defaults and ignores invalid values", () => {
    expect(parseModelsSearch(new URLSearchParams("enabled=maybe&page=-2"))).toEqual({
      provider: null,
      enabled: "all",
      q: "",
      page: 1,
    });
  });

  it("round-trips through the URL, leaving defaults out", () => {
    const search = parseModelsSearch(new URLSearchParams("provider=openrouter&enabled=disabled&q=gpt&page=3"));
    expect(search).toEqual({ provider: "openrouter", enabled: "disabled", q: "gpt", page: 3 });
    expect(toSearchParams(search)).toEqual({ provider: "openrouter", enabled: "disabled", q: "gpt", page: "3" });
    expect(toSearchParams({ provider: null, enabled: "all", q: " ", page: 1 })).toEqual({});
  });

  it("turns the search into the API query", () => {
    expect(toModelsQuery({ provider: null, enabled: "enabled", q: "x", page: 2 })).toEqual({
      provider: null,
      enabled: true,
      q: "x",
      limit: PAGE_SIZE,
      offset: PAGE_SIZE,
    });
    expect(toModelsQuery({ provider: "openai", enabled: "all", q: "", page: 1 }).enabled).toBeNull();
  });
});

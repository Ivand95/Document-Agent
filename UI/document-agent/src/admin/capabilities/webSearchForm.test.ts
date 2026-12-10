import { describe, expect, it } from "vitest";
import {
  WEB_SEARCH_KEY,
  raisesExposure,
  validateWebSearchForm,
  webSearchConfig,
  webSearchFormFromConfig,
} from "./webSearchForm";

describe("webSearchFormFromConfig", () => {
  it("uses the backend defaults for missing or invalid values", () => {
    expect(webSearchFormFromConfig({})).toEqual({
      maxInputDataClass: "public",
      searchDepth: "basic",
      maxResults: "5",
      includeDomains: "",
      excludeDomains: "",
    });
    expect(webSearchFormFromConfig({ max_input_data_class: "secret", search_depth: "deep", max_results: "7" })).toMatchObject({
      maxInputDataClass: "public",
      searchDepth: "basic",
      maxResults: "5",
    });
  });

  it("reads a saved config", () => {
    expect(
      webSearchFormFromConfig({
        max_input_data_class: "internal",
        search_depth: "advanced",
        max_results: 8,
        include_domains: ["boe.es", "bde.es"],
        exclude_domains: ["x.com"],
      }),
    ).toEqual({
      maxInputDataClass: "internal",
      searchDepth: "advanced",
      maxResults: "8",
      includeDomains: "boe.es\nbde.es",
      excludeDomains: "x.com",
    });
  });
});

describe("webSearchConfig", () => {
  it("sends the five keys, domains trimmed, without blanks or duplicates", () => {
    expect(
      webSearchConfig({
        maxInputDataClass: "public",
        searchDepth: "advanced",
        maxResults: "3",
        includeDomains: " boe.es \n\nboe.es\nbde.es",
        excludeDomains: "",
      }),
    ).toEqual({
      max_input_data_class: "public",
      search_depth: "advanced",
      max_results: 3,
      include_domains: ["boe.es", "bde.es"],
      exclude_domains: [],
    });
  });
});

describe("validateWebSearchForm", () => {
  const form = webSearchFormFromConfig({});

  it("accepts the defaults", () => {
    expect(validateWebSearchForm(form)).toEqual({});
  });

  it("checks max results", () => {
    for (const value of ["0", "9", "2.5", "", "abc"]) {
      expect(validateWebSearchForm({ ...form, maxResults: value }).maxResults, value).toBe("Entre 1 y 8.");
    }
  });

  it("checks the domain lists", () => {
    const many = Array.from({ length: 51 }, (_, i) => `d${i}.com`).join("\n");
    expect(validateWebSearchForm({ ...form, includeDomains: many }).includeDomains).toBe("Como máximo 50 dominios.");
    expect(validateWebSearchForm({ ...form, excludeDomains: "a".repeat(254) }).excludeDomains).toBe(
      "Cada dominio puede tener como máximo 253 caracteres.",
    );
  });
});

describe("raisesExposure", () => {
  it("is true above public", () => {
    const form = webSearchFormFromConfig({});
    expect(raisesExposure(form)).toBe(false);
    expect(raisesExposure({ ...form, maxInputDataClass: "internal" })).toBe(true);
    expect(raisesExposure({ ...form, maxInputDataClass: "sensitive" })).toBe(true);
  });
});

it("names the native tool", () => {
  expect(WEB_SEARCH_KEY).toBe("web_search");
});

it("round-trips a full valid config", () => {
  const config = {
    max_input_data_class: "internal",
    search_depth: "advanced",
    max_results: 6,
    include_domains: ["boe.es", "bde.es"],
    exclude_domains: ["x.com"],
  };
  expect(webSearchConfig(webSearchFormFromConfig(config))).toEqual(config);
});

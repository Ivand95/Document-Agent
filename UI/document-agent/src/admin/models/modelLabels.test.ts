// src/admin/models/modelLabels.test.ts
import { describe, expect, it } from "vitest";
import {
  discoverSummary,
  formatContext,
  formatCost,
  formatPrice,
  formatPricePair,
  formatTokens,
  providerLabel,
  shortId,
  splitRef,
  usageGroup,
} from "./modelLabels";

describe("formatting", () => {
  it("formats prices per million tokens without trailing zeros", () => {
    expect(formatPrice(null)).toBe("—");
    expect(formatPrice(0)).toBe("0");
    expect(formatPrice(0.00004)).toBe("< 0.0001");
    expect(formatPrice(0.4)).toBe("0.4");
    expect(formatPrice(0.075)).toBe("0.075");
    expect(formatPrice(1.60000001)).toBe("1.6");
    expect(formatPricePair(0.4, null)).toBe("0.4 / —");
  });

  it("abbreviates token counts", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(950_000)).toBe("950K");
    expect(formatTokens(999_999)).toBe("1M");
    expect(formatTokens(4_100_000)).toBe("4.1M");
    expect(formatContext(null)).toBe("—");
    expect(formatContext(128_000)).toBe("128K");
  });

  it("formats costs in dollars", () => {
    expect(formatCost(0)).toBe("$0.00");
    expect(formatCost(0.004)).toBe("< $0.01");
    expect(formatCost(12.4)).toBe("$12.40");
  });
});

describe("labels", () => {
  it("names providers and falls back to the key", () => {
    expect(providerLabel("openai")).toBe("OpenAI");
    expect(providerLabel("openrouter")).toBe("OpenRouter");
    expect(providerLabel("other")).toBe("other");
  });

  it("summarises a discovery", () => {
    expect(discoverSummary({ found: 476, added: 3, unavailable: 1 })).toBe(
      "476 encontrados · 3 nuevos (deshabilitados) · 1 ya no disponibles",
    );
  });

  it("describes usage groups, including their empty value", () => {
    expect(usageGroup("agent_key")).toEqual({ id: "agent_key", label: "Agente", empty: "— Sin agente" });
  });

  it("shortens ids", () => {
    expect(shortId("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe("0f8fad5b");
  });
});

describe("splitRef", () => {
  it("splits at the first colon", () => {
    expect(splitRef("openai:gpt-4.1-mini")).toEqual({ provider: "openai", modelId: "gpt-4.1-mini" });
    expect(splitRef("openrouter:vendor/model:free")).toEqual({ provider: "openrouter", modelId: "vendor/model:free" });
  });

  it("rejects values that aren't refs", () => {
    expect(splitRef("gpt")).toBeNull();
    expect(splitRef(":gpt")).toBeNull();
    expect(splitRef("openai:")).toBeNull();
  });
});

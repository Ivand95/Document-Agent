// src/admin/models/modelRefs.test.ts
import { describe, expect, it } from "vitest";
import type { LlmModel } from "../../utils/api/models";
import { matchRef, refSearch, resolveRefs } from "./modelRefs";

const model = (ref: string, id: string) => ({ ref, id }) as LlmModel;

describe("refSearch", () => {
  it("searches the ref's provider by a prefix of its model id, enabled or not", () => {
    expect(refSearch("openrouter:openai/gpt-4o")).toEqual({
      provider: "openrouter",
      enabled: null,
      q: "openai/gpt-4o",
      limit: 500,
      offset: 0,
    });
  });

  it("caps the search text at the backend's limit", () => {
    expect(refSearch(`openai:${"x".repeat(150)}`)?.q).toHaveLength(100);
  });

  it("is null for something that isn't a ref", () => {
    expect(refSearch("gpt-4o")).toBeNull();
    expect(refSearch("")).toBeNull();
  });
});

describe("matchRef", () => {
  it("takes only the exact ref, not one that merely contains it", () => {
    const found = [model("openrouter:openai/gpt-4o-mini", "a"), model("openrouter:openai/gpt-4o", "b")];
    expect(matchRef(found, "openrouter:openai/gpt-4o")?.id).toBe("b");
    expect(matchRef(found, "openai:gpt-4o")).toBeNull();
  });
});

describe("resolveRefs", () => {
  it("maps each distinct ref to its model id, or null when the allowlist doesn't have it", async () => {
    const asked: string[] = [];
    const find = async (ref: string) => {
      asked.push(ref);
      return ref === "openrouter:openai/gpt-4o" ? model(ref, "b") : null;
    };
    const ids = await resolveRefs(["openai:gpt-4o", "openrouter:openai/gpt-4o", "openai:gpt-4o"], find);
    expect(ids).toEqual({ "openai:gpt-4o": null, "openrouter:openai/gpt-4o": "b" });
    expect(asked).toEqual(["openai:gpt-4o", "openrouter:openai/gpt-4o"]);
  });

  it("fails as a whole when a lookup fails (the page then keeps the plain ref links)", async () => {
    const find = async () => {
      throw new Error("down");
    };
    await expect(resolveRefs(["openai:gpt-4o"], find)).rejects.toThrow("down");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import { chooseModel, clearModel, getMyModels } from "./myModels";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("my models api", () => {
  const auth = { headers: { Authorization: "Bearer tok" } };
  it("lists", async () => {
    const spy = vi.spyOn(http, "get").mockResolvedValue({ data: {} });
    await getMyModels("tok");
    expect(spy).toHaveBeenCalledWith("/me/models", { ...auth, signal: undefined });
  });
  it("chooses", async () => {
    const spy = vi.spyOn(http, "put").mockResolvedValue({ data: {} });
    await chooseModel("tok", "reports", "openai:gpt-5");
    expect(spy).toHaveBeenCalledWith("/me/models/reports", { model: "openai:gpt-5" }, auth);
  });
  it("clears", async () => {
    const spy = vi.spyOn(http, "delete").mockResolvedValue({ data: {} });
    await clearModel("tok", "documents");
    expect(spy).toHaveBeenCalledWith("/me/models/documents", auth);
  });
});

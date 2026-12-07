import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import { getStarterPrompts } from "./starterPrompts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("starter prompts api", () => {
  it("reads /me/starter-prompts with the token", async () => {
    const spy = vi.spyOn(http, "get").mockResolvedValue({ data: { starter_prompts: {} } });
    await getStarterPrompts("tok");
    expect(spy).toHaveBeenCalledWith("/me/starter-prompts", { headers: { Authorization: "Bearer tok" }, signal: undefined });
  });
});

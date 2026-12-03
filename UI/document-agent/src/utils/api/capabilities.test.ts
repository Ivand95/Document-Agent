import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "../axios";
import { listCapabilities, updateOperation } from "./capabilities";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("capabilities api", () => {
  it("filters the list by kind only when one is given", async () => {
    const get = vi.spyOn(http, "get").mockResolvedValue({ data: { capabilities: [] } });
    await listCapabilities("tok", "mcp");
    await listCapabilities("tok", null);
    expect(get.mock.calls[0][1]).toMatchObject({ params: { kind: "mcp" } });
    expect(get.mock.calls[1][1]).toMatchObject({ params: {} });
  });

  it("encodes the operation name in the path", async () => {
    const patch = vi.spyOn(http, "patch").mockResolvedValue({ data: {} });
    await updateOperation("tok", "c1", "db:query/x", { enabled: true });
    expect(patch).toHaveBeenCalledWith(
      "/admin/capabilities/c1/operations/db%3Aquery%2Fx",
      { enabled: true },
      { headers: { Authorization: "Bearer tok" } },
    );
  });
});

import { describe, expect, it } from "vitest";
import { formToLimits, limitsSummary, limitsToForm, operationNameError } from "./operationForm";

describe("limits", () => {
  it("round-trips and leaves empty fields out", () => {
    expect(limitsToForm({ timeout_seconds: 20 })).toEqual({ timeout: "20", maxOutput: "", maxRows: "" });
    expect(formToLimits({ timeout: "20", maxOutput: "", maxRows: " 500 " })).toEqual({
      ok: true,
      limits: { timeout_seconds: 20, max_rows: 500 },
    });
  });

  it("checks each range", () => {
    const result = formToLimits({ timeout: "0", maxOutput: "99", maxRows: "100001" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors).sort()).toEqual(["maxOutput", "maxRows", "timeout"]);
    expect(formToLimits({ timeout: "1.5", maxOutput: "", maxRows: "" }).ok).toBe(false);
  });

  it("summarises limits", () => {
    expect(limitsSummary({})).toBe("—");
    expect(limitsSummary({ timeout_seconds: 20, max_output_chars: 5000, max_rows: 10 })).toBe(
      "20 s · 5000 car. · 10 filas",
    );
  });
});

describe("operationNameError", () => {
  it("uses the backend's pattern", () => {
    expect(operationNameError("repo.list")).toBeNull();
    expect(operationNameError("db:query-1")).toBeNull();
    expect(operationNameError("-bad")).not.toBeNull();
    expect(operationNameError("")).not.toBeNull();
  });
});

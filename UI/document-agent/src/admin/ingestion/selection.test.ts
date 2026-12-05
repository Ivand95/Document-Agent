import { describe, expect, it } from "vitest";
import { MAX_SELECTION, isRunWaiting, toggleSelection } from "./selection";

describe("toggleSelection", () => {
  it("adds until five then ignores", () => {
    let sel: string[] = [];
    for (const p of ["a", "b", "c", "d", "e", "f"]) sel = toggleSelection(sel, p);
    expect(MAX_SELECTION).toBe(5);
    expect(sel).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("removes when already selected", () => {
    expect(toggleSelection(["a", "b", "c"], "b")).toEqual(["a", "c"]);
    expect(toggleSelection(["a", "b", "c", "d", "e"], "e")).toEqual(["a", "b", "c", "d"]);
  });

  it("does not mutate the input", () => {
    const input = ["a", "b"];
    toggleSelection(input, "c");
    toggleSelection(input, "a");
    expect(input).toEqual(["a", "b"]);
  });
});

describe("isRunWaiting", () => {
  it("is true only for a batch request", () => {
    expect(isRunWaiting({ mode: "batch" })).toBe(true);
    expect(isRunWaiting({ mode: "now" })).toBe(false);
    expect(isRunWaiting(null)).toBe(false);
    expect(isRunWaiting(undefined)).toBe(false);
  });
});

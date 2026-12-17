import { describe, expect, it } from "vitest";
import { toPreview, MAX_PREVIEW_ROWS } from "./preview.js";

describe("toPreview", () => {
  it("renders an array of objects as a bounded rows table", () => {
    const body = [
      { id: 1, sport: "run", load: 420 },
      { id: 2, sport: "ride", load: 180 },
    ];
    const preview = toPreview(body);
    expect(preview).toEqual({
      kind: "rows",
      columns: ["id", "sport", "load"],
      rows: [
        ["1", "run", "420"],
        ["2", "ride", "180"],
      ],
      total: 2,
      truncated: false,
    });
  });

  it("unions columns across rows and fills missing cells as empty", () => {
    const body = [{ a: 1 }, { a: 2, b: 3 }];
    const preview = toPreview(body);
    if (preview.kind !== "rows") throw new Error("expected rows");
    expect(preview.columns).toEqual(["a", "b"]);
    expect(preview.rows).toEqual([
      ["1", ""],
      ["2", "3"],
    ]);
  });

  it("caps rows at MAX_PREVIEW_ROWS and flags truncation with the true total", () => {
    const body = Array.from({ length: MAX_PREVIEW_ROWS + 5 }, (_, i) => ({ i }));
    const preview = toPreview(body);
    if (preview.kind !== "rows") throw new Error("expected rows");
    expect(preview.rows).toHaveLength(MAX_PREVIEW_ROWS);
    expect(preview.total).toBe(MAX_PREVIEW_ROWS + 5);
    expect(preview.truncated).toBe(true);
  });

  it("truncates long cell values", () => {
    const body = [{ note: "x".repeat(500) }];
    const preview = toPreview(body);
    if (preview.kind !== "rows") throw new Error("expected rows");
    expect(preview.rows[0][0].length).toBeLessThan(500);
    expect(preview.rows[0][0].endsWith("…")).toBe(true);
  });

  it("stringifies nested values inside a cell", () => {
    const body = [{ tags: ["a", "b"], meta: { n: 1 } }];
    const preview = toPreview(body);
    if (preview.kind !== "rows") throw new Error("expected rows");
    expect(preview.rows[0]).toEqual(['["a","b"]', '{"n":1}']);
  });

  it("renders a single object as key/value entries", () => {
    const preview = toPreview({ id: 7, firstname: "Sam" });
    expect(preview).toEqual({
      kind: "object",
      entries: [
        ["id", "7"],
        ["firstname", "Sam"],
      ],
      truncated: false,
    });
  });

  it("renders an array of scalars as a single-column table", () => {
    const preview = toPreview(["run", "ride"]);
    expect(preview).toEqual({
      kind: "rows",
      columns: ["value"],
      rows: [["run"], ["ride"]],
      total: 2,
      truncated: false,
    });
  });

  it("treats null and empty as an empty preview", () => {
    expect(toPreview(null)).toEqual({ kind: "empty" });
    expect(toPreview([])).toEqual({ kind: "empty" });
  });

  it("renders a bare scalar as text", () => {
    expect(toPreview("pong")).toEqual({ kind: "scalar", text: "pong" });
    expect(toPreview(42)).toEqual({ kind: "scalar", text: "42" });
  });
});

/**
 * Shape a source-check response body into a small, bounded preview for the
 * Sources panel — "what came back," so the author can see the connection is
 * pulling the right thing (their original pain point).
 *
 * This is the user's own data, previewed on a loopback dev tool at their
 * explicit request — but it is still deliberately bounded (row cap, cell cap)
 * so a large response never floods the browser, and it is derived only from
 * the parsed body: request headers, the resolved URL, and env-substituted
 * tokens never pass through here.
 */

export const MAX_PREVIEW_ROWS = 10;
const MAX_OBJECT_ENTRIES = 40;
const MAX_CELL_CHARS = 200;

export type PreviewData =
  | { kind: "rows"; columns: string[]; rows: string[][]; total: number; truncated: boolean }
  | { kind: "object"; entries: [string, string][]; truncated: boolean }
  | { kind: "scalar"; text: string }
  | { kind: "empty" };

export function toPreview(body: unknown): PreviewData {
  if (body === null || body === undefined) return { kind: "empty" };

  if (Array.isArray(body)) {
    if (body.length === 0) return { kind: "empty" };
    const sample = body.slice(0, MAX_PREVIEW_ROWS);

    if (sample.every((row) => isRecord(row))) {
      const columns: string[] = [];
      for (const row of sample) {
        for (const key of Object.keys(row as Record<string, unknown>)) {
          if (!columns.includes(key)) columns.push(key);
        }
      }
      const rows = sample.map((row) =>
        columns.map((col) => cell((row as Record<string, unknown>)[col])),
      );
      return { kind: "rows", columns, rows, total: body.length, truncated: body.length > sample.length };
    }

    // Array of scalars (or mixed) → a single-column table.
    return {
      kind: "rows",
      columns: ["value"],
      rows: sample.map((v) => [cell(v)]),
      total: body.length,
      truncated: body.length > sample.length,
    };
  }

  if (isRecord(body)) {
    const keys = Object.keys(body);
    const shown = keys.slice(0, MAX_OBJECT_ENTRIES);
    return {
      kind: "object",
      entries: shown.map((key) => [key, cell(body[key])]),
      truncated: keys.length > shown.length,
    };
  }

  return { kind: "scalar", text: cell(body) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** One cell: scalars as-is, nested values as compact JSON, all length-capped. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text =
    typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

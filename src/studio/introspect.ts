import { request, type HttpSource } from "../server/http.js";
import { readManifestState } from "./api.js";

/**
 * Read-only source introspection: what tables/columns does a source offer?
 *
 * Strategy is OpenAPI-first — PostgREST serves a Swagger 2.0 document at its
 * root that lists every exposed table with column types and PK/FK notes —
 * with a sample-GET fallback for APIs that have no such document. Either way
 * the result is SCHEMA METADATA ONLY: sampled row values are reduced to
 * names/types server-side and never reach the browser (same disclosure rule
 * as env-status). All fetching goes through the engine's `request()` — the
 * same env resolution and auth as real tool calls, GET only.
 *
 * Introspection informs the editor; it never writes the manifest. Column
 * `type` values are suggestions in the manifest's own schema grammar
 * (`string | int | float | date | datetime | enum[...]`).
 */

export interface ColumnInfo {
  name: string;
  /** Suggested manifest-grammar type. */
  type: string;
  /** The source's own type when it doesn't map cleanly (e.g. `boolean`). */
  rawType?: string;
  description?: string;
  required?: boolean;
}

export interface TableInfo {
  name: string;
  /** The request path serving this table (e.g. `/session`). */
  path: string;
  columns: ColumnInfo[];
}

export type IntrospectResult =
  | { ok: true; kind: "openapi"; tables: TableInfo[] }
  | { ok: true; kind: "sample"; table: TableInfo }
  | { ok: false; error: string };

export interface IntrospectOptions {
  manifestPath: string;
  /** Name of the source under `sources:` to introspect. */
  source: string;
  /** Path to sample when the source has no OpenAPI document. */
  path?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export async function introspectSource(opts: IntrospectOptions): Promise<IntrospectResult> {
  const state = readManifestState(opts.manifestPath);
  if (!state.ok) return { ok: false, error: state.error };

  const sources = state.manifest.sources;
  const source =
    sources !== null && typeof sources === "object" && !Array.isArray(sources)
      ? (sources as Record<string, unknown>)[opts.source]
      : undefined;
  if (source === undefined || source === null || typeof source !== "object") {
    return { ok: false, error: `no such source: ${opts.source}` };
  }

  const declared = source as Partial<HttpSource> & { type?: unknown };
  if (declared.type !== "http") {
    return { ok: false, error: `introspection supports type: http only (got ${String(declared.type)})` };
  }
  if (typeof declared.base_url !== "string") {
    return { ok: false, error: `source ${opts.source} has no base_url` };
  }

  const get = (path: string): Promise<unknown> =>
    request({
      source: declared as HttpSource,
      method: "GET",
      path,
      env: opts.env,
      fetchImpl: opts.fetchImpl,
    });

  try {
    const root = await get("/");
    const tables = tablesFromOpenApi(root);
    if (tables !== null) return { ok: true, kind: "openapi", tables };

    if (opts.path === undefined) {
      return {
        ok: false,
        error: `no OpenAPI document at the source root — provide a path to sample instead`,
      };
    }
    const sampled = await get(opts.path);
    return { ok: true, kind: "sample", table: tableFromSample(opts.path, sampled) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── OpenAPI mapping ──────────────────────────────────────────────────────────

/** Table list from a Swagger 2.0 or OpenAPI 3 document; null when it isn't one. */
function tablesFromOpenApi(doc: unknown): TableInfo[] | null {
  if (doc === null || typeof doc !== "object") return null;
  const { swagger, openapi, definitions, components } = doc as {
    swagger?: unknown;
    openapi?: unknown;
    definitions?: unknown;
    components?: { schemas?: unknown };
  };
  const schemas =
    typeof swagger === "string" && isRecord(definitions)
      ? definitions
      : typeof openapi === "string" && isRecord(components?.schemas)
        ? components.schemas
        : null;
  if (schemas === null) return null;

  const tables: TableInfo[] = [];
  for (const [name, definition] of Object.entries(schemas)) {
    if (!isRecord(definition) || !isRecord(definition.properties)) continue;
    const required = Array.isArray(definition.required) ? definition.required : [];
    const columns: ColumnInfo[] = [];
    for (const [colName, prop] of Object.entries(definition.properties)) {
      if (!isRecord(prop)) continue;
      const column: ColumnInfo = { name: colName, type: manifestType(prop) };
      const rawType = typeof prop.format === "string" ? prop.format : prop.type;
      if (typeof rawType === "string" && rawType !== column.type) column.rawType = rawType;
      if (typeof prop.description === "string") column.description = prop.description;
      if (required.includes(colName)) column.required = true;
      columns.push(column);
    }
    tables.push({ name, path: `/${name}`, columns });
  }
  return tables;
}

/** Map an OpenAPI property onto the manifest schema grammar. */
function manifestType(prop: Record<string, unknown>): string {
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    return `enum[${prop.enum.map(String).join(", ")}]`;
  }
  const format = typeof prop.format === "string" ? prop.format : "";
  switch (prop.type) {
    case "integer":
      return "int";
    case "number":
      return "float";
    case "boolean":
      return "string"; // no boolean in the manifest grammar
    case "string":
      if (format === "date") return "date";
      if (format === "date-time" || format.includes("timestamp")) return "datetime";
      return "string";
    default:
      return "string";
  }
}

// ── sample inference ─────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/** Column list inferred from one response row. Values are read, never returned. */
function tableFromSample(path: string, body: unknown): TableInfo {
  const row = Array.isArray(body) ? body[0] : body;
  const name = path.replace(/^\//, "").split("?")[0];
  if (!isRecord(row)) return { name, path, columns: [] };

  const columns: ColumnInfo[] = Object.entries(row).map(([colName, value]) => ({
    name: colName,
    type: inferType(value),
    ...(typeof value === "boolean" ? { rawType: "boolean" } : {}),
  }));
  return { name, path, columns };
}

function inferType(value: unknown): string {
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  if (typeof value === "boolean") return "string";
  if (typeof value === "string") {
    if (DATE_RE.test(value)) return "date";
    if (DATETIME_RE.test(value)) return "datetime";
  }
  return "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

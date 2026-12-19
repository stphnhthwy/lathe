import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { introspectSource } from "./introspect.js";

function tempManifest(): string {
  const dir = mkdtempSync(join(tmpdir(), "lathe-introspect-"));
  const yaml = [
    "capability: introspect-test",
    'version: "1"',
    "sources:",
    "  store:",
    "    type: http",
    "    base_url: ${API_URL}",
    "    headers:",
    "      apikey: ${API_KEY}",
    "  local:",
    "    type: sqlite",
    "    path: ./db.sqlite",
  ].join("\n");
  writeFileSync(join(dir, "capability.yaml"), yaml);
  return join(dir, "capability.yaml");
}

const env = { API_URL: "http://db.local", API_KEY: "key-abc" };

/** A fetch stub serving canned JSON bodies by pathname. */
function fakeFetch(routes: Record<string, unknown>): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const body = routes[url.pathname];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}

// Trimmed shape of what PostgREST serves at its root.
const postgrestSwagger = {
  swagger: "2.0",
  definitions: {
    session: {
      required: ["id", "logged_at"],
      properties: {
        id: { type: "integer", format: "bigint", description: "Note:\nThis is a Primary Key.<pk/>" },
        logged_at: { type: "string", format: "timestamp with time zone" },
        day: { type: "string", format: "date" },
        duration_min: { type: "integer", format: "integer" },
        load: { type: "number", format: "numeric" },
        sport: { type: "string", format: "text" },
        indoor: { type: "boolean", format: "boolean" },
      },
    },
    plan_week: {
      properties: {
        week_start: { type: "string", format: "date" },
        status: { type: "string", format: "text", enum: ["draft", "active", "done"] },
      },
    },
  },
};

describe("introspectSource — OpenAPI", () => {
  it("maps a PostgREST swagger root to tables with manifest-grammar types", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "store",
      env,
      fetchImpl: fakeFetch({ "/": postgrestSwagger }),
    });
    expect(result).toMatchObject({ ok: true, kind: "openapi" });
    if (!result.ok || result.kind !== "openapi") throw new Error("unreachable");

    const session = result.tables.find((t) => t.name === "session");
    expect(session?.path).toBe("/session");
    const byName = Object.fromEntries((session?.columns ?? []).map((c) => [c.name, c]));
    expect(byName.id).toMatchObject({ type: "int", required: true });
    expect(byName.id.description).toContain("Primary Key");
    expect(byName.logged_at.type).toBe("datetime");
    expect(byName.day.type).toBe("date");
    expect(byName.duration_min.type).toBe("int");
    expect(byName.load.type).toBe("float");
    expect(byName.sport.type).toBe("string");
    expect(byName.indoor).toMatchObject({ type: "string", rawType: "boolean" });

    const planWeek = result.tables.find((t) => t.name === "plan_week");
    const status = planWeek?.columns.find((c) => c.name === "status");
    expect(status?.type).toBe("enum[draft, active, done]");
  });

  it("maps an OpenAPI 3 components.schemas document the same way", async () => {
    const oas3 = {
      openapi: "3.0.0",
      components: {
        schemas: {
          item: {
            properties: {
              created_at: { type: "string", format: "date-time" },
              qty: { type: "integer" },
            },
          },
        },
      },
    };
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "store",
      env,
      fetchImpl: fakeFetch({ "/": oas3 }),
    });
    expect(result).toMatchObject({ ok: true, kind: "openapi" });
    if (!result.ok || result.kind !== "openapi") throw new Error("unreachable");
    const cols = Object.fromEntries(result.tables[0].columns.map((c) => [c.name, c.type]));
    expect(cols).toEqual({ created_at: "datetime", qty: "int" });
  });
});

describe("introspectSource — sample fallback", () => {
  const routes = {
    "/": { message: "welcome to some api" },
    "/activities": [
      {
        id: 42,
        start_date: "2026-07-01T09:30:00Z",
        day: "2026-07-01",
        distance: 5321.5,
        name: "Morning Run",
        secret_value: "do-not-leak-me",
      },
    ],
  };

  it("infers field names and types from a sampled row and discards values", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "store",
      path: "/activities",
      env,
      fetchImpl: fakeFetch(routes),
    });
    expect(result).toMatchObject({ ok: true, kind: "sample" });
    if (!result.ok || result.kind !== "sample") throw new Error("unreachable");
    expect(result.table.path).toBe("/activities");
    const cols = Object.fromEntries(result.table.columns.map((c) => [c.name, c.type]));
    expect(cols).toEqual({
      id: "int",
      start_date: "datetime",
      day: "date",
      distance: "float",
      name: "string",
      secret_value: "string",
    });
    expect(JSON.stringify(result)).not.toContain("do-not-leak-me");
    expect(JSON.stringify(result)).not.toContain("Morning Run");
  });

  it("asks for a path when the root is not an OpenAPI document and no path was given", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "store",
      env,
      fetchImpl: fakeFetch(routes),
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("path");
  });
});

describe("introspectSource — guards and failures", () => {
  it("refuses a non-http source", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "local",
      env,
      fetchImpl: fakeFetch({}),
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("http");
  });

  it("returns an unknown source as an error result", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "nope",
      env,
      fetchImpl: fakeFetch({}),
    });
    expect(result.ok).toBe(false);
  });

  it("surfaces a missing env var as an error result, not a throw", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "store",
      env: {},
      fetchImpl: fakeFetch({ "/": postgrestSwagger }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("API_URL");
  });

  it("surfaces an HTTP failure as an error result", async () => {
    const result = await introspectSource({
      manifestPath: tempManifest(),
      source: "store",
      path: "/missing",
      env,
      fetchImpl: fakeFetch({ "/": { hello: 1 } }),
    });
    expect(result.ok).toBe(false);
  });
});

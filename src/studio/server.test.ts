import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startStudio, type StudioHandle } from "./server.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const exampleDir = join(projectRoot, "examples", "training-coach");

// Handles opened by a test; closed after each.
let open: StudioHandle[] = [];

async function studio(opts: Parameters<typeof startStudio>[0]): Promise<StudioHandle> {
  const handle = await startStudio({ port: 0, ...opts });
  open.push(handle);
  return handle;
}

afterEach(async () => {
  for (const h of open) await h.close();
  open = [];
});

function tempCapability(yamlText: string): string {
  const dir = mkdtempSync(join(tmpdir(), "lathe-studio-"));
  writeFileSync(join(dir, "capability.yaml"), yamlText);
  return dir;
}

/**
 * A scratch copy of the training-coach manifest — for writes (never touch the
 * example) and for env behavior (a dev's real `.env` in the example dir must
 * not bleed into tests).
 */
function exampleCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "lathe-studio-put-"));
  copyFileSync(join(exampleDir, "capability.yaml"), join(dir, "capability.yaml"));
  return dir;
}

describe("GET /api/manifest", () => {
  it("returns the parsed manifest, empty issues, and an mtime for a valid capability", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await fetch(`${h.url}/api/manifest`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      manifest: { capability: string; sources: Record<string, unknown> };
      issues: unknown[];
      mtimeMs: number;
    };
    expect(body.ok).toBe(true);
    expect(body.manifest.capability).toBe("training-coach");
    expect(Object.keys(body.manifest.sources)).toEqual(["strava", "store"]);
    expect(body.issues).toEqual([]);
    expect(typeof body.mtimeMs).toBe("number");
  });

  it("reports on-disk existence per references[] entry", async () => {
    const dir = tempCapability(
      [
        "capability: t",
        "version: 0.0.1",
        "references:",
        "  - ./exists.md",
        "  - ./missing.md",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "exists.md"), "# here\n");
    const h = await studio({ dir });
    const body = (await (await fetch(`${h.url}/api/manifest`)).json()) as {
      referenceStatus: Record<string, boolean>;
    };
    expect(body.referenceStatus).toEqual({ "./exists.md": true, "./missing.md": false });
    rmSync(dir, { recursive: true, force: true });
  });

  it("still returns the raw manifest alongside issues when validation fails (invalid still opens)", async () => {
    const dir = tempCapability(
      // missing required `version`; tool declares neither steps nor reads/writes
      ["capability: broken", "tools:", "  - name: nothing_declared", ""].join("\n"),
    );
    const h = await studio({ dir });
    const body = (await (await fetch(`${h.url}/api/manifest`)).json()) as {
      ok: boolean;
      manifest: { capability: string };
      issues: { path: string; message: string }[];
    };
    expect(body.ok).toBe(true);
    expect(body.manifest.capability).toBe("broken");
    expect(body.issues.length).toBeGreaterThan(0);
    expect(body.issues.map((i) => i.path)).toContain("version");
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports a parse error (not a crash) for YAML that does not parse", async () => {
    const dir = tempCapability("capability: [unclosed");
    const h = await studio({ dir });
    const res = await fetch(`${h.url}/api/manifest`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("YAML parse error");
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports a missing manifest file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lathe-studio-empty-"));
    const h = await studio({ dir });
    const body = (await (await fetch(`${h.url}/api/manifest`)).json()) as {
      ok: boolean;
      error: string;
    };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("cannot read");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("PUT /api/manifest", () => {
  async function loadedMtime(h: StudioHandle): Promise<number> {
    const body = (await (await fetch(`${h.url}/api/manifest`)).json()) as { mtimeMs: number };
    return body.mtimeMs;
  }

  function put(h: StudioHandle, body: unknown): Promise<Response> {
    return fetch(`${h.url}/api/manifest`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("applies path-scoped edits, changing only the targeted lines on disk", async () => {
    const dir = exampleCopy();
    const before = readFileSync(join(dir, "capability.yaml"), "utf8");
    const h = await studio({ dir });
    const res = await put(h, {
      baseMtimeMs: await loadedMtime(h),
      edits: [
        { op: "set", path: ["sources", "store", "base_url"], value: "http://127.0.0.1:54321/rest/v1" },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      manifest: { sources: { store: { base_url: string } } };
      issues: unknown[];
      mtimeMs: number;
    };
    expect(body.ok).toBe(true);
    expect(body.manifest.sources.store.base_url).toBe("http://127.0.0.1:54321/rest/v1");
    expect(body.issues).toEqual([]);

    const after = readFileSync(join(dir, "capability.yaml"), "utf8");
    const changed = after.split("\n").filter((line, i) => line !== before.split("\n")[i]);
    expect(changed).toEqual([
      "    base_url: http://127.0.0.1:54321/rest/v1                 # local Supabase or hosted",
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("409s a stale write and leaves the file untouched", async () => {
    const dir = exampleCopy();
    const before = readFileSync(join(dir, "capability.yaml"), "utf8");
    const h = await studio({ dir });
    const res = await put(h, {
      baseMtimeMs: (await loadedMtime(h)) - 1000,
      edits: [{ op: "set", path: ["version"], value: "9.9.9" }],
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("changed on disk");
    expect(readFileSync(join(dir, "capability.yaml"), "utf8")).toBe(before);
    rmSync(dir, { recursive: true, force: true });
  });

  it("400s a bad edit (remove of a missing key) and leaves the file untouched", async () => {
    const dir = exampleCopy();
    const before = readFileSync(join(dir, "capability.yaml"), "utf8");
    const h = await studio({ dir });
    const res = await put(h, {
      baseMtimeMs: await loadedMtime(h),
      edits: [{ op: "remove", path: ["sources", "store", "nope"] }],
    });
    expect(res.status).toBe(400);
    expect(readFileSync(join(dir, "capability.yaml"), "utf8")).toBe(before);
    rmSync(dir, { recursive: true, force: true });
  });

  it("400s a malformed body", async () => {
    const dir = exampleCopy();
    const h = await studio({ dir });
    for (const bad of [
      { edits: "not-an-array", baseMtimeMs: 1 },
      { edits: [{ op: "set", path: "not-a-path", value: 1 }], baseMtimeMs: 1 },
      { edits: [{ op: "set", path: ["a"], value: { nested: true } }], baseMtimeMs: 1 },
      { edits: [] },
    ]) {
      const res = await put(h, bad);
      expect(res.status).toBe(400);
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("GET /api/env-status", () => {
  it("reports every referenced ${VAR} as resolved or missing, never values", async () => {
    const h = await studio({
      dir: exampleCopy(), // not exampleDir — a dev's real .env there must not bleed in
      env: { STRAVA_TOKEN: "secret-token" },
    });
    const res = await fetch(`${h.url}/api/env-status`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { vars: Record<string, boolean> };
    expect(body.vars).toEqual({
      STRAVA_TOKEN: true,
      SUPABASE_URL: false,
      SUPABASE_KEY: false,
    });
    expect(JSON.stringify(body)).not.toContain("secret-token");
  });

  it("reports the .env file as absent when the directory has none", async () => {
    const dir = exampleCopy();
    const h = await studio({ dir, env: {} });
    const body = (await (await fetch(`${h.url}/api/env-status`)).json()) as {
      envFile: { found: boolean; path: string };
    };
    expect(body.envFile).toEqual({ found: false, path: join(dir, ".env") });
  });

  it("resolves vars from a .env beside capability.yaml and reports the file, never its values", async () => {
    const dir = tempCapability(
      ["capability: env-test", 'version: "1"', "sources:", "  api:", "    type: http", "    base_url: ${API_URL}"].join(
        "\n",
      ),
    );
    writeFileSync(join(dir, ".env"), "API_URL=http://from-dotenv.local\n");
    const h = await studio({ dir, env: {} });
    const body = (await (await fetch(`${h.url}/api/env-status`)).json()) as {
      vars: Record<string, boolean>;
      envFile: { found: boolean; path: string };
    };
    expect(body.vars).toEqual({ API_URL: true });
    expect(body.envFile).toEqual({ found: true, path: join(dir, ".env") });
    expect(JSON.stringify(body)).not.toContain("from-dotenv");
  });
});

describe("POST /api/validate-formula", () => {
  function validate(h: StudioHandle, body: unknown): Promise<Response> {
    return fetch(`${h.url}/api/validate-formula`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("accepts a metric formula against the client-sent draft context", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await validate(h, {
      kind: "metric",
      formula: "rolling_load(7d) / rolling_load(28d)",
      metrics: ["rolling_load"],
      schema: { session: ["logged_at", "load"] },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns the engine's error for an unknown name as a result, not a 500", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await validate(h, {
      kind: "metric",
      formula: "sum(session.weight)",
      metrics: [],
      schema: { session: ["logged_at", "load"] },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("session.weight");
  });

  it("validates the window alongside the formula", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await validate(h, {
      kind: "metric",
      formula: "sum(session.load)",
      window: "14w",
      schema: { session: ["load"] },
    });
    const body = (await res.json()) as { ok: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("14w");
  });

  it("validates derived formulas against entity fields", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await validate(h, {
      kind: "derived",
      formula: "duration_min * rpe",
      fields: ["duration_min", "rpe"],
    });
    expect(await res.json()).toEqual({ ok: true });
  });

  it("rejects a malformed body with 400", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await validate(h, { kind: "average", formula: "x" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/source-introspect", () => {
  const env = {
    STRAVA_TOKEN: "tok-123",
    SUPABASE_URL: "http://db.local",
    SUPABASE_KEY: "key-456",
  };

  const swagger = {
    swagger: "2.0",
    definitions: { session: { properties: { load: { type: "number" } } } },
  };

  function introspect(h: StudioHandle, body: unknown): Promise<Response> {
    return fetch(`${h.url}/api/source-introspect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function countingFetch(): { impl: typeof fetch; calls: () => number } {
    let n = 0;
    const impl = (async () => {
      n += 1;
      return new Response(JSON.stringify(swagger), { status: 200 });
    }) as typeof fetch;
    return { impl, calls: () => n };
  }

  it("returns tables and serves repeat requests from the session cache", async () => {
    const counter = countingFetch();
    const h = await studio({ dir: exampleDir, env, fetchImpl: counter.impl });

    const first = (await (await introspect(h, { source: "store" })).json()) as {
      ok: boolean;
      kind: string;
      tables: Array<{ name: string }>;
    };
    expect(first.ok).toBe(true);
    expect(first.kind).toBe("openapi");
    expect(first.tables.map((t) => t.name)).toEqual(["session"]);

    await introspect(h, { source: "store" });
    expect(counter.calls()).toBe(1);

    await introspect(h, { source: "store", refresh: true });
    expect(counter.calls()).toBe(2);
  });

  it("clears the cache after a successful manifest write", async () => {
    const dir = tempCapability(
      ["capability: cache-test", 'version: "1"', "sources:", "  api:", "    type: http", "    base_url: http://x.local"].join(
        "\n",
      ),
    );
    const counter = countingFetch();
    const h = await studio({ dir, env: {}, fetchImpl: counter.impl });

    await introspect(h, { source: "api" });
    const { mtimeMs } = (await (await fetch(`${h.url}/api/manifest`)).json()) as { mtimeMs: number };
    const put = await fetch(`${h.url}/api/manifest`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        edits: [{ op: "set", path: ["summary"], value: "changed" }],
        baseMtimeMs: mtimeMs,
      }),
    });
    expect(put.status).toBe(200);

    await introspect(h, { source: "api" });
    expect(counter.calls()).toBe(2);
  });

  it("does not cache failures", async () => {
    let n = 0;
    const flaky = (async () => {
      n += 1;
      return n === 1
        ? new Response("down", { status: 503 })
        : new Response(JSON.stringify(swagger), { status: 200 });
    }) as typeof fetch;
    const h = await studio({ dir: exampleDir, env, fetchImpl: flaky });

    const first = (await (await introspect(h, { source: "store" })).json()) as { ok: boolean };
    expect(first.ok).toBe(false);
    const second = (await (await introspect(h, { source: "store" })).json()) as { ok: boolean };
    expect(second.ok).toBe(true);
  });

  it("rejects a malformed body with 400", async () => {
    const h = await studio({ dir: exampleDir, env });
    const res = await introspect(h, { path: "/x" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/source-check", () => {
  const env = {
    STRAVA_TOKEN: "tok-123",
    SUPABASE_URL: "http://db.local",
    SUPABASE_KEY: "key-456",
  };

  function check(h: StudioHandle, body: unknown): Promise<Response> {
    return fetch(`${h.url}/api/source-check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("makes one GET through the http adapter and reports ok + status", async () => {
    const calls: { url: string; auth?: string }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        auth: (init?.headers as Record<string, string>)?.Authorization,
      });
      return new Response("[]", { status: 200 });
    }) as typeof fetch;

    const h = await studio({ dir: exampleDir, env, fetchImpl });
    const res = await check(h, { source: "strava", path: "/athlete" });
    expect(res.status).toBe(200);
    expect((await res.json()) as object).toEqual({
      ok: true,
      status: 200,
      preview: { kind: "empty" },
    });
    expect(calls).toEqual([
      { url: "https://www.strava.com/api/v3/athlete", auth: "Bearer tok-123" },
    ]);
  });

  it("returns a bounded rows preview of the response body", async () => {
    const rows = [
      { id: 1, sport: "run", load: 420 },
      { id: 2, sport: "ride", load: 180 },
    ];
    const fetchImpl = (async () => new Response(JSON.stringify(rows), { status: 200 })) as typeof fetch;
    const h = await studio({ dir: exampleDir, env, fetchImpl });
    const body = (await (await check(h, { source: "store", path: "/session" })).json()) as {
      ok: boolean;
      preview: { kind: string; columns: string[]; rows: string[][]; total: number };
    };
    expect(body.ok).toBe(true);
    expect(body.preview.kind).toBe("rows");
    expect(body.preview.columns).toEqual(["id", "sport", "load"]);
    expect(body.preview.rows).toHaveLength(2);
    expect(body.preview.total).toBe(2);
  });

  it("reports a non-2xx response as ok: false with the status", async () => {
    const fetchImpl = (async () => new Response("nope", { status: 503 })) as typeof fetch;
    const h = await studio({ dir: exampleDir, env, fetchImpl });
    const body = (await (await check(h, { source: "store" })).json()) as {
      ok: boolean;
      status: number;
      error: string;
    };
    expect(body.ok).toBe(false);
    expect(body.status).toBe(503);
    expect(body.error).toContain("503");
  });

  it("reports a missing env var as ok: false without calling out", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    const h = await studio({ dir: exampleDir, env: {}, fetchImpl });
    const body = (await (await check(h, { source: "strava" })).json()) as {
      ok: boolean;
      error: string;
    };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("STRAVA_TOKEN");
    expect(called).toBe(false);
  });

  it("rejects unknown sources and non-http sources", async () => {
    const dir = tempCapability(
      [
        "capability: t",
        "version: 0.0.1",
        "sources:",
        "  db: { type: postgres }",
        "",
      ].join("\n"),
    );
    const h = await studio({ dir });
    const unknown = (await (await check(h, { source: "nope" })).json()) as { ok: boolean; error: string };
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain("no such source");
    const nonHttp = (await (await check(h, { source: "db" })).json()) as { ok: boolean; error: string };
    expect(nonHttp.ok).toBe(false);
    expect(nonHttp.error).toContain("http");
    rmSync(dir, { recursive: true, force: true });
  });

  it("400s any method other than GET — connection checks are read-only", async () => {
    const h = await studio({ dir: exampleDir, env });
    const res = await check(h, { source: "store", method: "POST" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("read-only");
  });
});

describe("API misc", () => {
  it("404s an unknown API route as JSON", async () => {
    const h = await studio({ dir: exampleDir });
    const res = await fetch(`${h.url}/api/nope`);
    expect(res.status).toBe(404);
    expect((await res.json()) as object).toHaveProperty("error");
  });
});

describe("static UI serving", () => {
  function tempUi(): string {
    const dir = mkdtempSync(join(tmpdir(), "lathe-studio-ui-"));
    writeFileSync(join(dir, "index.html"), "<html><body>studio</body></html>");
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets", "app.js"), "console.log('ui')");
    return dir;
  }

  it("serves index.html at / and assets with content types", async () => {
    const staticDir = tempUi();
    const h = await studio({ dir: exampleDir, staticDir });

    const index = await fetch(`${h.url}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("text/html");
    expect(await index.text()).toContain("studio");

    const js = await fetch(`${h.url}/assets/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    rmSync(staticDir, { recursive: true, force: true });
  });

  it("falls back to index.html for client-side routes (SPA)", async () => {
    const staticDir = tempUi();
    const h = await studio({ dir: exampleDir, staticDir });
    const res = await fetch(`${h.url}/sources`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("studio");
    rmSync(staticDir, { recursive: true, force: true });
  });

  it("does not serve files outside the static dir", async () => {
    const staticDir = tempUi();
    const h = await studio({ dir: exampleDir, staticDir });
    // Encoded traversal: must not escape staticDir; the SPA fallback or a 404
    // are both acceptable — leaked file content is not.
    const res = await fetch(`${h.url}/..%2f..%2fetc%2fpasswd`);
    const text = await res.text();
    expect(text).not.toContain("root:");
    rmSync(staticDir, { recursive: true, force: true });
  });

  it("503s when the UI bundle is absent (built package not present in dev)", async () => {
    const h = await studio({ dir: exampleDir, staticDir: join(tmpdir(), "lathe-no-such-ui") });
    const res = await fetch(`${h.url}/`);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("not built");
  });
});

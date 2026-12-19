# Studio Structured Inputs — Introspection, .env Auto-load, Selects & Pickers

## Context

The M7 studio shipped as a purely declarative editor: every input on the Sources and Behavior panels is a free-text field (even enums like `auth.kind`), the Tools panel is view-only, and "Check connection" fails unless the user manually exported env vars in the shell that launched `lathe studio` (the studio never reads `.env`). The user wants:

1. **Selectable source items** — when a source (connection) exists, introspect it and offer its tables/columns as things to pick instead of typing blind.
2. **Structure in the Behavior panel** — type dropdowns, enum chips, structured metric windows, real formula validation, with source columns displayed for mapping.
3. **Working connection checks** — auto-load `.env` so `POST /api/source-check` resolves credentials.

**Explicitly out of scope (user decision):** live row data / read preview — deferred again. Introspection returns schema metadata only, never row values.

**Shaping decisions (confirmed via AskUserQuestion):**
- Introspection: OpenAPI (PostgREST root doc) + sample-GET fallback for non-OpenAPI APIs.
- Selection UI: schema mapping picker, tools reads/writes pickers, formula insert pickers. No read preview.
- `.env`: auto-load from capability dir in **both** `lathe studio` and `lathe serve`; shell env always wins.
- Behavior structure: type dropdown, enum chips, structured metrics (window value+`d`, live formula validation), `auth.kind` select. Keep current panel structure, shadcn components.
- Standards: testing/tdd, cli/commands, manifest/spec-not-code, global/commits.

**Verified constraints:**
- `package.json` engines is `node >=18` → cannot use `process.loadEnvFile` (20.12+); hand-roll a ~30-line parser instead.
- Vendored shadcn set (`studio/src/components/ui/`) has **no select/popover/command** — must vendor them (Base-UI + `cn-*` classes in `studio/src/style-nova.css`, same porting style as commit `e20710c`).
- `src/server/formula.ts` has no separable parse step — validation = run the private `evaluate()` recursive-descent parser with validating stub hooks.
- `src/studio/yaml-edit.ts` `setAt` **throws on scalar↔map replacement** (lines 66–74, 94–103) — type transitions (e.g. plain type → `{derived: …}`) must emit an ordered `remove` + `set` pair (the edit buffer applies edits in order).
- Everything injected: `buildServer`, `request()`, `startStudio` all accept an `env` option — no `process.env` mutation needed.
- Frontend has no test infra; gate is `tsc --noEmit` + vite build. Pure helpers in `studio/src/lib/*.test.ts` with relative imports run under the root vitest (no vitest config restricts globs).

**Key reuse (do not reimplement):**
- `request()` / `resolveEnv` / `buildAuthHeaders` — `src/server/http.ts:100,47,62` (ONLY code doing HTTP; ENV_REF at :40)
- `sourceCheck` guard pattern — `src/studio/api.ts:201-243`; `envStatus` — `api.ts:155-175`
- entity→source derivation — `src/server/build.ts:55-61` + `entityFromPath` (`src/server/pipeline.ts:143-145`)
- Schema type grammar — `src/server/schema-to-zod.ts`; window grammar — exported `parseWindowDays` in `formula.ts`
- Edit-op save path — `applyEditsToJson` (`studio/src/lib/manifest.ts`), `applyEdits` (`src/studio/yaml-edit.ts`)
- Shared fixture: `examples/training-coach/capability.yaml`

---

## Task 1 — Save spec documentation

Create `agent-os/specs/2026-07-21-1915-studio-structured-inputs/` in the repo:

- **plan.md** — this full plan.
- **shape.md** — scope (the 3 user pain points), decisions list above, context (visuals: none — follow existing studio shadcn look; references: studio M7 spec at `agent-os/specs/2026-07-21-0952-m7-studio-declarative-editor/`, `src/studio/*`, `src/server/http.ts`; product alignment: extends M7 studio, respects invariant "lathe owns no data" — introspection is metadata-only, and spec-not-code — the manifest never gains introspected data automatically, user picks are explicit edits).
- **standards.md** — full content of `agent-os/standards/testing/tdd.md`, `cli/commands.md`, `manifest/spec-not-code.md`, `global/commits.md`.
- **references.md** — pointers table: sourceCheck/envStatus (`src/studio/api.ts`), http adapter (`src/server/http.ts`), entitySources (`src/server/build.ts:55-61`), yaml-edit scalar↔map limitation, panels (`studio/src/panels/*`), vendored ui components list.
- No visuals/ folder (none provided).

## Task 2 — Slice 1: .env auto-load (backend)

**Create** `src/server/env-file.ts` + `env-file.test.ts`. **Modify** `src/commands/studio.ts`, `src/commands/serve.ts`, `src/studio/server.ts`, `src/studio/api.ts`.

- `readEnvFile(dir)` → `{ found, path, names, vars }` — parses `<dir>/.env`: `KEY=VALUE`, `#` comments, blank lines, optional single/double quotes, CRLF, `=` in values; no expansion. `mergeEnv(file, base = process.env)` = `{ ...file.vars, ...base }` — **shell env wins**.
- `studio.ts` and `serve.ts`: load from the capability dir, pass merged env through the existing `env` options (`startStudio`, `buildServer`); log `loaded .env (N vars)` to **stderr**.
- `envStatus` response grows: `{ vars: {VAR: bool}, envFile: { found, path } }` — booleans + path only, never values.
- Tests: parser cases, missing file → `found:false`, precedence, `envStatus` reports envFile, integration test (temp dir with `.env` → `/api/env-status` shows resolved).

## Task 3 — Slice 2: formula validation endpoint

**Modify** `src/server/formula.ts` (+tests), `src/studio/api.ts` (+tests), `src/studio/server.ts` (+tests).

- Export `validateDerivedFormula(formula, fields)` and `validateMetricFormula(formula, {metrics, schema})` → `{ok:true} | {ok:false, error}` — implemented by running the existing private `evaluate()` with validating stub hooks (idents return 1 / throw on unknown; aggregate args must be known `entity.field`; metric-call args must pass `parseWindowDays`). Grammar errors already throw.
- Route `POST /api/validate-formula` — body `{kind: "metric"|"derived", formula, window?, metrics?, schema?, fields?}`. Name context comes **from the client draft** (must reflect unsaved edits), unlike source-check's saved-file contract. Pure `validateFormulaBody()` in api.ts, tested directly; malformed body → 400.
- Test fixtures from training-coach: `sum(session.load)`, `rolling_load(7d) / rolling_load(28d)`, `duration_min * rpe`; plus unknown ident, bad window, unbalanced parens.

## Task 4 — Slice 3: source introspection endpoint

**Create** `src/studio/introspect.ts` + `introspect.test.ts`. **Modify** `src/studio/server.ts` (+tests).

- `introspectSource({manifestPath, source, path?, env?, fetchImpl?})` → `{ok:true, kind:"openapi", tables: TableInfo[]} | {ok:true, kind:"sample", table} | {ok:false, error}` where `TableInfo = {name, path, columns: {name, type, rawType?, description?, required?}[]}`.
- Same guards as `sourceCheck`: saved manifest, source exists, `type:"http"`, `base_url`. All fetches through `request()` — GET only.
- Step 1: `GET /`; recognize Swagger 2.0 (`swagger`+`definitions`, what PostgREST serves) and OpenAPI 3 (`openapi`+`components.schemas`). Type mapping targets the manifest grammar: `integer→int`, `number→float`, `string`+`format:date→date`, `format:date-time→datetime`, `enum:[..]→enum[a, b]`, `boolean→string` with `rawType:"boolean"`; pass `description` and `required` through.
- Step 2 fallback: no OpenAPI + `path` given → GET path, infer field names/types from first array element (or object); **discard values server-side — response is names/types only**. No path + no OpenAPI → `{ok:false, error:"no OpenAPI document … provide a path to sample"}`.
- Route `POST /api/source-introspect` body `{source, path?, refresh?}`. Cache: `Map` in the `startStudio` closure keyed `source\0path`, cleared on successful `PUT /api/manifest`, bypassed by `refresh:true`. Failures are `{ok:false}` results with HTTP 200 (source-check contract).
- Tests with fake `fetchImpl`: PostgREST-style swagger with session/plan_week; OpenAPI 3; sample fallback (assert no row values leak); missing env var → error result; non-http refusal; cache hit/invalidation/refresh.

## Task 5 — Slice 4: structured inputs (frontend)

**Vendor** `studio/src/components/ui/select.tsx`, `popover.tsx` (Base-UI style; hand-port `cn-select`/`cn-popover` styles into `style-nova.css` if the registry output doesn't match — porting pattern per commit `e20710c`). **Create** `studio/src/lib/schema-types.ts` (+`schema-types.test.ts`, relative imports), `studio/src/lib/validate.ts` (debounced validate-formula client). **Modify** `studio/src/panels/sources.tsx`, `behavior.tsx`, `App.tsx`.

All controls emit existing `onSet`/`onRemove` edit ops — nothing new in the save path.

- `sources.tsx:147`: `auth.kind` → Select of `bearer`/`oauth2` (the only kinds `buildAuthHeaders` honors); render an unknown on-disk value as an extra item (no data loss).
- `behavior.tsx` FieldEditor (:181): type → Select `string|int|float|date|datetime|enum|derived|custom…`.
  - enum → set `enum[]` then chips editor (Badge + × + add input; `parseEnum`/`formatEnum` helpers) — each change is ONE `set` of the whole `enum[a, b]` string.
  - derived → **ordered `remove(path)` + `set([...path,"derived"], "")` pair** (yaml-edit can't replace scalar with map); switching back likewise `remove` + `set` scalar.
  - custom… → current free Input (schema-to-zod tolerates unknown types).
- MetricsCard (:314): window → number Input + fixed `d` suffix (grammar is exactly `\d+d`); formula Input + debounced `POST /api/validate-formula` (kind:metric, draft-derived names) → check badge or inline error. Same wiring for derived expressions (kind:derived, entity fields).
- `App.tsx`: env-file badge from Slice 1 (`.env loaded` / hint pointing at `.env` when vars missing).
- Gate: vitest on schema-types helpers; `npm --prefix studio run typecheck` + vite build; manual pass with `lathe studio` on training-coach.

## Task 6 — Slice 5: Tools panel editable reads/writes with pickers

**Create** `studio/src/lib/introspect.ts` — `useIntrospection(source, path?)` hook (fetch wrapper, client cache, refresh; shared with Slice 6). **Modify** `studio/src/panels/tools.tsx`, `App.tsx` (pass `onSet`/`onRemove` to ToolsPanel).

- Mirror `classifyTool` client-side (steps array → pipeline; reads array → metric; `{source,path}` → atomic). Pipelines stay view-only.
- Atomic tools: source → Select over `Object.keys(draft.sources)`; path → Select from introspected tables **plus always a "custom…" free-Input item** (introspection informs, never gates — Strava has no OpenAPI root). Emits plain `set` ops on `["tools", i, "reads"|"writes", "source"|"path"]`. `query`/`prefer` stay view-only.
- Metric-read tools: checkbox list of draft metric names (indexed set/remove like the computed_locked toggler) — include only if it stays small.
- Remove the view-only banner for atomic tools; keep for pipelines.
- Tests: classify/helpers vitest; typecheck/build; manual save → verify comment-preserving YAML diff.

## Task 7 — Slice 6: schema mapping picker + formula insert pickers

**Modify** `studio/src/lib/manifest.ts` (+ create `manifest.test.ts`), `studio/src/panels/behavior.tsx`.

- `entityBindings(manifest)` → `Record<entity, {source, path}>` — replicate `build.ts:55-61` exactly (atomic-read only, `entityFromPath` = strip leading `/` + split `?`, first binding wins). Computed from the **draft** so unsaved tool edits count. Test against training-coach shape (first-binding-wins, pipeline/metric ignored, malformed reads ignored).
- EntityCard: "reads from `store` · `/session`" badge; introspect the bound source; columns not yet declared appear in an "Add from source" popover (name, suggested type, description); click → `onSet(["schema", entity, col], suggestedType)` — explicit user edit only (spec-not-code). Unbound entities render as today.
- Formula insert pickers: popover beside metric-formula/derived inputs listing `entity.field` tokens (draft schema), metric names, aggregate templates; insert at cursor via `selectionStart` ref — text input stays source of truth. Pure client-side.
- Tests: `entityBindings` + token-insertion helper vitest; typecheck/build.

---

## Verification (end-to-end)

1. `npm test` + `npm run build` + studio typecheck/build green after every slice (tdd build gate).
2. Live smoke against the local Supabase stack (per memory: `SUPABASE_URL=http://localhost:8000`, key from `stack/.env` — never print values):
   - Put a `.env` next to `examples/training-coach/capability.yaml` → `lathe studio` → env badges resolved, **Check connection succeeds** (pain point 3 fixed).
   - Sources: auth.kind is a select. Tools: pick source `store`, path `/session` from the introspected dropdown. Behavior: session entity shows store's columns; add one via the picker; set a field type via dropdown; edit an enum via chips; type a bad formula → inline engine error; fix it → check badge.
   - Save → `git diff examples/training-coach/capability.yaml` shows only the targeted lines changed (comments/order preserved).
3. `lathe serve` in a dir with `.env` resolves sources without exported shell vars; an exported var still overrides the file.

## Commits

One `feat: studio slice N — …` commit per slice, plus `docs:` for the spec folder (Task 1), per global/commits.

---

## Slice 7 (follow-up) — response preview on the connection check

Added after the six slices at the user's explicit request ("show a small table in the
connections tab showing what the response was"). This **reverses** the "no live row data /
read preview" scope decision above — a conscious, user-owned choice.

- `src/studio/preview.ts` (`toPreview`, pure, tested) shapes a response body into a bounded
  preview: array-of-objects → rows table (≤10 rows, unioned columns, cells capped), single
  object → key/value entries, array-of-scalars → one-column table, else scalar/empty.
- `sourceCheck` now captures the body it already fetched and returns `preview?: PreviewData`.
  Still GET-only, still reads the saved file. **The invariant held:** the preview derives only
  from the parsed body — resolved env values, tokens, and request headers never pass through
  it (`request()` returns the body, not headers). Bounded so a large response can't flood the
  browser. It is the user's own data on a loopback tool, shown at their request.
- Sources panel: a path input on each check (prefilled from the first atomic read/write
  declared against that source — e.g. `store` → `/session`), so the check can hit something
  real instead of the bare root; the response renders via `ResponsePreview` (vendored Table).
- This is also how you meaningfully check Strava: set `STRAVA_TOKEN` in `.env`, type
  `/athlete` as the path (the `/api/v3` root returns 404 even when authed).
- Verified live against the local Supabase: `store` + `/session` → reachable · 200 with real
  session rows in the table.

---

## Slice 8 (follow-up) — create entity from a source table

Follow-up to a design conversation: the user noted that after connecting they still had to
know a path (`/session`) and hold the response shape in their head to map it. This closes that
loop for the schema step.

- Behavior panel gains a "Create entity from a source" control (`CreateEntityFromSource` in
  `studio/src/panels/behavior.tsx`): pick a source, pick an introspected table, and every
  column becomes a schema field with its suggested type in one click — nothing to retype or
  remember. Columns already declared are shown disabled/"declared"; if the entity already
  exists the button becomes "Add N fields to `<name>`" and never clobbers existing fields.
- Pure composition of existing primitives (`useIntrospection` + `onSet`) — no new plumbing.
  Each field added is still an explicit edit (spec-not-code).
- Verified live against the local Supabase: source `store` → table `pantry` (a table not in
  the manifest) → 6 columns with types + PK/nullable notes → "Create entity pantry (6 fields)"
  created the entity with correct types and 6 unsaved edits. Discarded (example untouched).
- Bigger "Source Explorer" (browse tables + sample rows + map in one screen) was scoped and
  deferred; this is the highest-leverage slice of it.

# References for Studio Structured Inputs

## Similar Implementations / Reuse Targets

### Connection check (the pattern introspection extends)

- **Location:** `src/studio/api.ts` (`sourceCheck`), `src/studio/server.ts` (route + GET-only guard)
- **Relevance:** `POST /api/source-introspect` uses the same guard sequence (saved manifest →
  source exists → `type: http` → `base_url`), the same "a failed check is a result, not a 500"
  contract, and the same read-only stance.
- **Key patterns:** injected `env`/`fetchImpl` for tests; booleans-only disclosure.

### The http adapter (the only code that performs HTTP)

- **Location:** `src/server/http.ts` — `request()`, `resolveEnv()`, `buildAuthHeaders()`,
  `ENV_REF`
- **Relevance:** introspection and `.env`-resolved checks must go through `request()` so env
  resolution and auth behave identically to real tool calls. `bearer`/`oauth2` in
  `buildAuthHeaders` is the closed set behind the new `auth.kind` select.

### Entity→source derivation

- **Location:** `src/server/build.ts:55-61` + `entityFromPath` (`src/server/pipeline.ts:143-145`)
- **Relevance:** the Behavior panel's mapping picker derives which source/table an entity
  reads from exactly this way; `entityBindings` in `studio/src/lib/manifest.ts` mirrors it
  client-side (established lib/manifest.ts mirroring pattern), pinned by tests on the
  training-coach fixture.

### Comment-preserving save path

- **Location:** `src/studio/yaml-edit.ts` (`applyEdits`), `studio/src/lib/manifest.ts`
  (`applyEditsToJson`)
- **Relevance:** every new control emits the same set/remove edit ops. Constraint discovered
  during shaping: `setAt` throws on scalar↔map replacement (yaml-edit.ts:66-74, 94-103) —
  type transitions emit ordered `remove` + `set` pairs.

### Formula engine

- **Location:** `src/server/formula.ts` — private `evaluate()` recursive-descent parser,
  exported `parseWindowDays`
- **Relevance:** no separable parse step exists; validation runs `evaluate()` with validating
  stub hooks. `parseWindowDays` (`^\d+d$`) is the whole window grammar behind the number+`d`
  control.

### Panels being upgraded

- **Location:** `studio/src/panels/sources.tsx` (auth.kind at ~:147, SourceCheck at :333),
  `studio/src/panels/behavior.tsx` (FieldEditor :181, MetricsCard :314),
  `studio/src/panels/tools.tsx` (view-only)
- **Relevance:** structure stays; inputs upgrade in place.

### Vendored shadcn components

- **Location:** `studio/src/components/ui/` — alert, badge, button, card, checkbox, input,
  label, scroll-area, separator, skeleton, table, tabs, textarea (Base-UI + `cn-*` classes in
  `studio/src/style-nova.css`)
- **Relevance:** select and popover are missing and get vendored the same way (porting
  pattern: commit `e20710c`).

### Prior spec

- **Location:** `agent-os/specs/2026-07-21-0952-m7-studio-declarative-editor/`
- **Relevance:** the M7 shape explicitly deferred the read preview and set the
  secrets-never-reach-the-browser rule this spec keeps; slice-based delivery pattern
  continues from there.

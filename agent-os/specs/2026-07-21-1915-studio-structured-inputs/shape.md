# Studio Structured Inputs — Shaping Notes

## Scope

Three pain points from using the M7 studio, addressed in one feature arc:

1. **Selectable source items** — a declared source (connection) should be introspectable so
   its tables/columns become things to *pick*, not strings to retype. Introspection strategy:
   fetch the OpenAPI doc at the source's `base_url` root (PostgREST serves one), fall back to
   a read-only sample GET whose response is reduced to field names/types server-side.
2. **Structure in the Behavior panel** — replace free-text-everything with a field type
   select, enum chips, structured metric windows (`N` + `d`), and live formula validation
   backed by the engine's real parser. Source columns display where mapping happens.
3. **Working connection checks** — `lathe studio` (and `lathe serve`) auto-load `.env` from
   the capability directory so `POST /api/source-check` resolves `${VAR}` credentials without
   the user remembering to export vars.

## Decisions

- **Introspection: OpenAPI + sample fallback.** Swagger 2.0 (`swagger`+`definitions`,
  PostgREST) and OpenAPI 3 (`openapi`+`components.schemas`) recognized; otherwise sample a
  caller-named path. All fetches go through the engine's `request()` — same env/auth path as
  real tool calls, GET only.
- **No live row data / read preview.** Deferred again (was also deferred in M7 review).
  Introspection responses are schema metadata only; sample-fallback rows are discarded
  server-side, values never reach the browser.
- **.env in both `studio` and `serve`.** Shell-exported env always wins over the file, so the
  change is purely additive. Hand-rolled ~30-line parser (engines is `node >=18`, so
  `process.loadEnvFile` from 20.12+ was rejected). Env values still never serialize to the
  browser — only resolved/missing booleans plus the file's found/path.
- **Selection UI lands in three places:** schema mapping picker (Behavior panel), tools
  reads/writes pickers (Tools panel becomes editable for atomic tools), formula insert
  pickers. Every picker keeps a free-text escape hatch — introspection informs, never gates.
- **Keep the existing panel structure and shadcn look.** Add selects/popovers where needed
  (vendored the same way as the existing 13 components); no redesign.
- **Spec-not-code holds:** the manifest never gains introspected data automatically. Every
  pick is an explicit user edit emitted through the existing set/remove edit-op save path.
- **yaml-edit constraint:** `setAt` refuses scalar↔map replacement, so the type→derived
  toggle emits an ordered `remove` + `set` pair.

## Context

- **Visuals:** None — follow the existing studio's shadcn/nova look; bring in dropdowns where
  necessary using shad components (user direction).
- **References:** M7 studio spec (`agent-os/specs/2026-07-21-0952-m7-studio-declarative-editor/`),
  `src/studio/*`, `src/server/http.ts`, `src/server/build.ts`, `studio/src/panels/*`. See
  references.md.
- **Product alignment:** Extends M7 (studio) on the roadmap. Respects invariant "lathe owns
  no data" — introspection is metadata-only evidence about a source, not data ownership — and
  "the manifest never executes."

## Standards Applied

- testing/tdd — every backend slice is vitest-first; the training-coach example is the fixture.
- cli/commands — `.env` loading is a library (`src/server/env-file.ts`) the commands call.
- manifest/spec-not-code — introspection informs the editor, never executes or auto-writes.
- global/commits — one `feat: studio slice N — …` commit per slice.

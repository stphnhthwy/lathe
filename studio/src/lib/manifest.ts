// The studio's read model, mirroring src/studio/api.ts (ManifestState).
// The manifest is the RAW parsed YAML — possibly zod-invalid — so every
// field access here is defensive.

export interface ManifestIssue {
  path: string
  message: string
}

export type ManifestState =
  | {
      ok: true
      manifest: Record<string, unknown>
      issues: ManifestIssue[]
      mtimeMs: number
      referenceStatus: Record<string, boolean>
    }
  | { ok: false; error: string }

export type Dict = Record<string, unknown>

// ── Edits (mirrors src/studio/yaml-edit.ts) ─────────────────────────────────

export type EditPath = (string | number)[]

export type ScalarValue = string | number | boolean | null

export type ManifestEdit =
  | { op: "set"; path: EditPath; value: ScalarValue }
  | { op: "remove"; path: EditPath }

/** Stable key for an edit path, for comparing edits that target the same node. */
export function pathKey(path: EditPath): string {
  return path.map(String).join("\u0000")
}

export function getAtPath(manifest: Dict, path: EditPath): unknown {
  let cur: unknown = manifest
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined
    cur = (cur as Dict)[key]
  }
  return cur
}

/**
 * The client-side preview of what the server's YAML splice will produce:
 * pending edits applied *in order* to the manifest JSON. The order matters —
 * sequence indexes are interpreted against the state each edit sees, exactly
 * as the server applies them — so the buffer is an array, never keyed/merged.
 * The server remains the writer; this only feeds the controlled form inputs.
 */
export function applyEditsToJson(manifest: Dict, edits: ManifestEdit[]): Dict {
  const draft = structuredClone(manifest)
  for (const edit of edits) {
    let cur: unknown = draft
    let missed = false
    for (let i = 0; i < edit.path.length - 1; i++) {
      const key = edit.path[i]
      const next = (cur as Dict)[key]
      if (next === null || typeof next !== "object") {
        if (edit.op === "remove") {
          missed = true
          break
        }
        // Create the missing intermediate; a numeric next key means a sequence.
        ;(cur as Dict)[key] = typeof edit.path[i + 1] === "number" ? [] : {}
      }
      cur = (cur as Dict)[key]
    }
    if (missed) continue
    const last = edit.path[edit.path.length - 1]
    if (edit.op === "remove") {
      if (Array.isArray(cur)) cur.splice(Number(last), 1)
      else delete (cur as Dict)[last]
    } else {
      ;(cur as Dict)[last] = edit.value
    }
  }
  return draft
}

export function asDict(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Dict)
    : {}
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : value === undefined ? "" : String(value)
}

/** Every `${VAR}` referenced anywhere in a value (same contract as resolveEnv). */
export function envRefs(value: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      for (const m of v.matchAll(/\$\{([A-Z0-9_]+)\}/gi)) out.add(m[1])
    } else if (Array.isArray(v)) {
      v.forEach(walk)
    } else if (v !== null && typeof v === "object") {
      Object.values(v).forEach(walk)
    }
  }
  walk(value)
  return [...out]
}

/** Entity name a path targets (`/plan_week` → `plan_week`) — mirrors src/server/pipeline.ts. */
export function entityFromPath(path: string): string {
  return path.replace(/^\//, "").split("?")[0]
}

/**
 * Bind each schema entity to where its rows are read — the same derivation
 * `buildServer` uses (atomic-read tools only, first binding wins), computed
 * over the DRAFT so unsaved tool edits count. Mirrors src/server/build.ts.
 */
export function entityBindings(manifest: Dict): Record<string, { source: string; path: string }> {
  const bindings: Record<string, { source: string; path: string }> = {}
  for (const tool of asArray(manifest.tools).map(asDict)) {
    if (Array.isArray(tool.steps) || Array.isArray(tool.reads)) continue
    const reads = tool.reads
    if (
      reads === null ||
      typeof reads !== "object" ||
      typeof (reads as Dict).source !== "string" ||
      typeof (reads as Dict).path !== "string"
    ) {
      continue
    }
    const spec = reads as { source: string; path: string }
    const entity = entityFromPath(spec.path)
    if (!bindings[entity]) bindings[entity] = { source: spec.source, path: spec.path }
  }
  return bindings
}

/** Token insertion for the formula pickers; the text input stays the source of truth. */
export function insertAtCursor(
  text: string,
  token: string,
  cursor: number | null,
): { text: string; cursor: number } {
  const at = cursor ?? text.length
  return { text: text.slice(0, at) + token + text.slice(at), cursor: at + token.length }
}

/** A schema field's display type: plain string, or an object with `derived`. */
export function fieldType(value: unknown): { type: string; derived?: string } {
  if (typeof value === "string") return { type: value }
  const dict = asDict(value)
  if (typeof dict.derived === "string") {
    return { type: "derived", derived: dict.derived }
  }
  return { type: JSON.stringify(value) }
}

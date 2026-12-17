// Client mirror of the engine's tool classification (src/server/tools.ts) —
// the established lib pattern: both sides pinned by tests over the
// training-coach example. Relative imports so the root vitest runs this.

export type ToolKind = "pipeline" | "metric" | "atomic-read" | "atomic-write" | "unsupported"

export interface CallSpec {
  source: string
  path: string
}

export function isCallSpec(value: unknown): value is CallSpec {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { source?: unknown }).source === "string" &&
    typeof (value as { path?: unknown }).path === "string"
  )
}

/** Decide what kind of tool this is — purely from its declared shape. */
export function classifyTool(tool: Record<string, unknown>): ToolKind {
  if (Array.isArray(tool.steps)) return "pipeline"
  if (Array.isArray(tool.reads)) return "metric"
  if (isCallSpec(tool.reads)) return "atomic-read"
  if (isCallSpec(tool.writes)) return "atomic-write"
  return "unsupported"
}

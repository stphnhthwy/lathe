// Pure helpers for the manifest's schema-type grammar
// (`string | int | float | date | datetime | enum[...] | { derived }`).
// Mirrors src/server/schema-to-zod.ts; relative imports only so the root
// vitest suite picks these up without studio build config.

export const SCALAR_TYPES = ["string", "int", "float", "date", "datetime"] as const

export type TypeChoice = (typeof SCALAR_TYPES)[number] | "enum" | "derived" | "custom"

/** Which editor shape a schema field value gets. */
export function classifyType(value: unknown): TypeChoice {
  if (value !== null && typeof value === "object") {
    return typeof (value as { derived?: unknown }).derived === "string" ? "derived" : "custom"
  }
  if (typeof value !== "string") return "custom"
  if (isEnumType(value)) return "enum"
  return (SCALAR_TYPES as readonly string[]).includes(value) ? (value as TypeChoice) : "custom"
}

export function isEnumType(type: string): boolean {
  return /^enum\[.*\]$/.test(type)
}

/** `enum[a, b]` → `["a", "b"]`; tolerant of stray spaces and empties. */
export function parseEnum(type: string): string[] {
  if (!isEnumType(type)) return []
  return type
    .slice("enum[".length, -1)
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "")
}

export function formatEnum(values: string[]): string {
  return `enum[${values.join(", ")}]`
}

/** `14d` → 14; null for anything the engine's window grammar rejects. */
export function parseWindow(window: string): number | null {
  const match = /^(\d+)d$/.exec(window.trim())
  return match ? Number(match[1]) : null
}

export function formatWindow(days: number): string {
  return `${days}d`
}

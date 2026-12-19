import * as React from "react"

// Client for POST /api/validate-formula — the engine's own parser run with
// validating hooks against the DRAFT's names, debounced per keystroke.

export type FormulaCheck = { ok: true } | { ok: false; error: string }

export type ValidationState = { status: "idle" | "pending" | "ok" | "invalid"; error?: string }

export interface MetricContext {
  kind: "metric"
  formula: string
  window?: string
  metrics: string[]
  schema: Record<string, string[]>
}

export interface DerivedContext {
  kind: "derived"
  formula: string
  fields: string[]
}

const DEBOUNCE_MS = 350

/** Live formula validation; `idle` while the formula is empty. */
export function useFormulaValidation(request: MetricContext | DerivedContext): ValidationState {
  const [state, setState] = React.useState<ValidationState>({ status: "idle" })
  const body = JSON.stringify(request)

  React.useEffect(() => {
    if (request.formula.trim() === "") {
      setState({ status: "idle" })
      return
    }
    setState((prev) => (prev.status === "idle" ? { status: "pending" } : prev))
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/validate-formula", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        })
        const check = (await res.json()) as FormulaCheck & { error?: string }
        if (stale) return
        if (!res.ok) setState({ status: "idle" }) // malformed request — not the user's fault
        else if (check.ok) setState({ status: "ok" })
        else setState({ status: "invalid", error: check.error })
      } catch {
        if (!stale) setState({ status: "idle" }) // server unreachable — don't nag
      }
    }, DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- body is the serialized request
  }, [body])

  return state
}

import { describe, expect, it } from "vitest"
import { entityBindings, entityFromPath, insertAtCursor } from "./manifest.js"

// Tool shapes lifted from examples/training-coach/capability.yaml.
const manifest = {
  tools: [
    { name: "import_recent", steps: [{}, {}], writes: "store.session" },
    { name: "get_history", reads: { source: "store", path: "/session?order=logged_at.desc" } },
    { name: "save_plan", writes: { source: "store", path: "/plan_week" } },
    { name: "weekly_checkin", reads: ["rolling_load", "acwr"] },
  ],
}

describe("entityBindings (client mirror of src/server/build.ts)", () => {
  it("binds entities from atomic-read tools, stripping query strings", () => {
    expect(entityBindings(manifest)).toEqual({
      session: { source: "store", path: "/session?order=logged_at.desc" },
    })
  })

  it("first binding wins when two reads target the same entity", () => {
    const m = {
      tools: [
        { reads: { source: "a", path: "/session" } },
        { reads: { source: "b", path: "/session?x=1" } },
      ],
    }
    expect(entityBindings(m)).toEqual({ session: { source: "a", path: "/session" } })
  })

  it("ignores pipelines, metric tools, writes, and malformed reads", () => {
    const m = {
      tools: [
        { steps: [{}], reads: { source: "a", path: "/x" } }, // pipeline first
        { reads: ["metric_name"] },
        { writes: { source: "a", path: "/y" } },
        { reads: { source: "a" } },
      ],
    }
    expect(entityBindings(m)).toEqual({})
  })

  it("handles a missing tools key", () => {
    expect(entityBindings({})).toEqual({})
  })
})

describe("entityFromPath", () => {
  it("strips the leading slash and any query", () => {
    expect(entityFromPath("/plan_week")).toBe("plan_week")
    expect(entityFromPath("/session?limit=60")).toBe("session")
  })
})

describe("insertAtCursor", () => {
  it("inserts at the given position", () => {
    expect(insertAtCursor("sum()", "session.load", 4)).toEqual({
      text: "sum(session.load)",
      cursor: 16,
    })
  })

  it("appends when the cursor is unknown", () => {
    expect(insertAtCursor("acwr / ", "rolling_load(7d)", null)).toEqual({
      text: "acwr / rolling_load(7d)",
      cursor: 23,
    })
  })
})

import { describe, expect, it } from "vitest"
import { classifyTool } from "./tools.js"

// Shapes lifted from examples/training-coach/capability.yaml.
describe("classifyTool (client mirror of src/server/tools.ts)", () => {
  it("classifies a steps array as a pipeline", () => {
    expect(classifyTool({ name: "import_recent", steps: [{}, {}] })).toBe("pipeline")
  })

  it("classifies a reads array of metric names as a metric tool", () => {
    expect(classifyTool({ name: "weekly_checkin", reads: ["rolling_load", "acwr"] })).toBe("metric")
  })

  it("classifies a reads call-spec as an atomic read", () => {
    expect(
      classifyTool({ name: "get_history", reads: { source: "store", path: "/session" } }),
    ).toBe("atomic-read")
  })

  it("classifies a writes call-spec as an atomic write", () => {
    expect(
      classifyTool({ name: "save_plan", writes: { source: "store", path: "/plan_week" } }),
    ).toBe("atomic-write")
  })

  it("returns unsupported for malformed reads/writes", () => {
    expect(classifyTool({ reads: { source: "store" } })).toBe("unsupported")
    expect(classifyTool({})).toBe("unsupported")
  })
})

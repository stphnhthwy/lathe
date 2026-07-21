import { describe, expect, it } from "vitest"
import {
  classifyType,
  formatEnum,
  formatWindow,
  isEnumType,
  parseEnum,
  parseWindow,
} from "./schema-types.js"

describe("classifyType", () => {
  it("recognizes every scalar of the manifest grammar", () => {
    for (const t of ["string", "int", "float", "date", "datetime"]) {
      expect(classifyType(t)).toBe(t)
    }
  })

  it("recognizes enum and derived shapes", () => {
    expect(classifyType("enum[run, ride]")).toBe("enum")
    expect(classifyType({ derived: "duration_min * rpe" })).toBe("derived")
  })

  it("falls back to custom for unknown strings and shapes", () => {
    expect(classifyType("uuid")).toBe("custom")
    expect(classifyType({ weird: true })).toBe("custom")
    expect(classifyType(7)).toBe("custom")
  })
})

describe("enum round-trip", () => {
  it("parses and formats the canonical form losslessly", () => {
    expect(parseEnum("enum[base, build, peak]")).toEqual(["base", "build", "peak"])
    expect(formatEnum(["base", "build", "peak"])).toBe("enum[base, build, peak]")
  })

  it("tolerates sloppy spacing and empty entries when parsing", () => {
    expect(parseEnum("enum[ a,b , ,c ]")).toEqual(["a", "b", "c"])
    expect(parseEnum("enum[]")).toEqual([])
  })

  it("returns [] for a non-enum type", () => {
    expect(isEnumType("string")).toBe(false)
    expect(parseEnum("string")).toEqual([])
  })
})

describe("window round-trip", () => {
  it("matches the engine's ^\\d+d$ grammar", () => {
    expect(parseWindow("14d")).toBe(14)
    expect(parseWindow(" 7d ")).toBe(7)
    expect(formatWindow(28)).toBe("28d")
  })

  it("rejects anything else", () => {
    expect(parseWindow("14w")).toBeNull()
    expect(parseWindow("d")).toBeNull()
    expect(parseWindow("")).toBeNull()
  })
})

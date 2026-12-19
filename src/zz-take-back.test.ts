import { it, expect } from "vitest";

// Throwaway: fails on purpose (SH-76 take-back test).
it("fails on purpose", () => {
  expect(1).toBe(2);
});

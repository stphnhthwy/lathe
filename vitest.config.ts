import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Root src plus the studio's pure lib helpers (dependency-free .ts only —
    // component .tsx tests would need the studio's own build setup).
    include: ["src/**/*.test.ts", "studio/src/lib/**/*.test.ts"],
  },
});

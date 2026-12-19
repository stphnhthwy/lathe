import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeEnv, readEnvFile } from "./env-file.js";

function tempDirWithEnv(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "lathe-env-"));
  writeFileSync(join(dir, ".env"), text);
  return dir;
}

describe("readEnvFile", () => {
  it("reports found: false when no .env exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "lathe-env-"));
    const file = readEnvFile(dir);
    expect(file.found).toBe(false);
    expect(file.path).toBe(join(dir, ".env"));
    expect(file.vars).toEqual({});
    expect(file.names).toEqual([]);
  });

  it("parses KEY=VALUE lines, skipping comments and blanks", () => {
    const dir = tempDirWithEnv(
      ["# comment", "", "SUPABASE_URL=http://localhost:8000", "  # indented comment", "TOKEN=abc"].join(
        "\n",
      ),
    );
    const file = readEnvFile(dir);
    expect(file.found).toBe(true);
    expect(file.vars).toEqual({ SUPABASE_URL: "http://localhost:8000", TOKEN: "abc" });
    expect(file.names).toEqual(["SUPABASE_URL", "TOKEN"]);
  });

  it("keeps = characters inside the value", () => {
    const dir = tempDirWithEnv("KEY=a=b=c");
    expect(readEnvFile(dir).vars).toEqual({ KEY: "a=b=c" });
  });

  it("strips matching single or double quotes and trims unquoted values", () => {
    const dir = tempDirWithEnv(
      ['A="quoted value"', "B='single # not a comment'", "C=  padded  ", "D=\"\""].join("\n"),
    );
    expect(readEnvFile(dir).vars).toEqual({
      A: "quoted value",
      B: "single # not a comment",
      C: "padded",
      D: "",
    });
  });

  it("handles CRLF line endings and export prefixes", () => {
    const dir = tempDirWithEnv("export A=1\r\nB=2\r\n");
    expect(readEnvFile(dir).vars).toEqual({ A: "1", B: "2" });
  });

  it("ignores lines without = and invalid keys", () => {
    const dir = tempDirWithEnv(["not a var line", "1BAD=x", "GOOD=y"].join("\n"));
    expect(readEnvFile(dir).vars).toEqual({ GOOD: "y" });
  });

  it("does not expand ${refs} in values", () => {
    const dir = tempDirWithEnv("A=${OTHER}/path");
    expect(readEnvFile(dir).vars).toEqual({ A: "${OTHER}/path" });
  });

  it("last assignment wins for a repeated key", () => {
    const dir = tempDirWithEnv("A=1\nA=2");
    expect(readEnvFile(dir).vars).toEqual({ A: "2" });
  });
});

describe("mergeEnv", () => {
  it("returns the base env merged over the file vars (shell wins)", () => {
    const dir = tempDirWithEnv("FROM_FILE=file\nSHARED=file");
    const merged = mergeEnv(readEnvFile(dir), { SHARED: "shell", SHELL_ONLY: "yes" });
    expect(merged.FROM_FILE).toBe("file");
    expect(merged.SHARED).toBe("shell");
    expect(merged.SHELL_ONLY).toBe("yes");
  });

  it("passes the base through untouched when the file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "lathe-env-"));
    const merged = mergeEnv(readEnvFile(dir), { A: "1" });
    expect(merged).toEqual({ A: "1" });
  });
});

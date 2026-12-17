import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Minimal `.env` reader for the capability directory. Hand-rolled on purpose:
 * `process.loadEnvFile` needs Node 20.12+ (engines allows >=18) and mutates
 * `process.env` globally, while everything downstream (`buildServer`,
 * `startStudio`, `request`) takes an injected env — so this stays a pure
 * read + merge with no global side effects.
 *
 * Grammar: `KEY=VALUE` lines, `#` comments, blank lines, optional `export `
 * prefix, matching single/double quotes stripped, no `${VAR}` expansion.
 */

export interface EnvFile {
  found: boolean;
  /** Absolute path of the `.env` looked for (whether or not it exists). */
  path: string;
  /** Variable names in file order, for logging counts without values. */
  names: string[];
  vars: Record<string, string>;
}

const LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

export function readEnvFile(dir: string): EnvFile {
  const path = join(dir, ".env");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { found: false, path, names: [], vars: {} };
  }

  const vars: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = LINE.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      (value[0] === '"' || value[0] === "'") &&
      value[value.length - 1] === value[0]
    ) {
      value = value.slice(1, -1);
    }
    vars[match[1]] = value;
  }
  return { found: true, path, names: Object.keys(vars), vars };
}

/** File vars merged under the base env — an already-set base var always wins. */
export function mergeEnv(file: EnvFile, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...file.vars, ...base };
}

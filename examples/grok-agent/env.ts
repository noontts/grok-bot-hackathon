import { readFileSync } from "node:fs";
import { join } from "node:path";

// Fill repo-root .env.local once. Shell variables still win.
export function loadLocalEnv() {
  const candidates = [
    join(import.meta.dirname, ".env"),
    join(import.meta.dirname, "../../.env.local"),
    join(import.meta.dirname, "../../.env"),
  ];
  for (const path of candidates) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith("\"") && value.endsWith("\"")) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

import { existsSync, readFileSync } from "node:fs";

// Append-only logs are read line by line. A line cut short by a power cut or a crash is skipped instead of
// breaking the whole page; health counts such lines so the owner sees them. The money ledger does NOT use
// this: a broken spend line must stop spending (fail closed), not be skipped.
export function readJsonLines<T>(file: string): T[] {
  return scanJsonLines<T>(file).rows;
}

export function scanJsonLines<T>(file: string): { rows: T[]; broken: number } {
  if (!existsSync(file)) return { rows: [], broken: 0 };
  const rows: T[] = [];
  let broken = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const value: unknown = JSON.parse(line);
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        broken += 1;
        continue;
      }
      rows.push(value as T);
    } catch {
      broken += 1;
    }
  }
  return { rows, broken };
}

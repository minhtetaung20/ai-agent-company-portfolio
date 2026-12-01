import { readAll } from "./store.ts";
import type { LogRecord } from "./types.ts";

// Replay applies the same rules as append, in file order, by reading through the store.
// It does not write, and it does not decide that an action may be performed.
export function replay(filePath: string): LogRecord[] {
  return readAll(filePath);
}

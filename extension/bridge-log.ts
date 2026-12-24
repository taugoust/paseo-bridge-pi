import fs from "node:fs";
import path from "node:path";

// Keep the bridge log bounded: once it reaches the limit, the current file
// becomes `<file>.1` (replacing any older copy) and a new file is started.
export const BRIDGE_LOG_MAX_BYTES = 1024 * 1024;

export function appendBridgeLog(
  file: string,
  message: string,
  maxBytes: number = BRIDGE_LOG_MAX_BYTES,
  now: Date = new Date(),
): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, `${file}.1`);
    } catch {
      // missing file: nothing to rotate
    }
    fs.appendFileSync(file, `${now.toISOString()} ${message}\n`);
  } catch {
    // never let logging break the TUI
  }
}

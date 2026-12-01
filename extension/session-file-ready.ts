import { stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export async function waitForSessionFile(file: string, signal: AbortSignal): Promise<boolean> {
  while (!signal.aborted) {
    try {
      if ((await stat(file)).size > 0) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      await delay(100, undefined, { signal });
    } catch {
      return false;
    }
  }
  return false;
}

import { constants, lstat, open, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function processStartToken(pid: number): string | null {
  if (process.platform !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/);
    return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${fields[19]}`;
  } catch {
    return null;
  }
}

// File provenance lives only as long as this request's snapshot, never as an
// authorization cache. Final verification can reopen just the exposed records.
const snapshotFiles = new WeakMap<any[], Map<any, string>>();

/** Bounded private metadata only; never read child history or snapshot files. */
export async function readPrivateChildRuntimes(checkBudget: () => void = () => {}) {
  return readRuntimeFiles(undefined, checkBudget);
}

export async function recheckPrivateChildRuntimes(
  snapshot: any[],
  rows: any[],
  checkBudget: () => void = () => {},
) {
  const files = snapshotFiles.get(snapshot);
  if (!files) throw new Error("Child runtime snapshot is unavailable.");
  const runtimes = new Set(rows.map((row) => row.runtimeId).filter(Boolean));
  const names = snapshot
    .filter((record) => runtimes.has(record.runtimeId))
    .map((record) => files.get(record)!);
  if (!names.length) return [];
  return readRuntimeFiles(names, checkBudget);
}

async function readRuntimeFiles(selected: string[] | undefined, checkBudget: () => void) {
  checkBudget();
  const directory = join(homedir(), ".pi", "paseo-bridge", "runtimes");
  const dir = await lstat(directory);
  if (
    !dir.isDirectory() ||
    dir.isSymbolicLink() ||
    dir.uid !== process.getuid?.() ||
    (dir.mode & 0o777) !== 0o700
  )
    throw new Error("Child runtime registry is unavailable.");
  checkBudget();
  const names = selected ?? (await readdir(directory)).filter((name) => name.endsWith(".json"));
  if (names.length > 4096) throw new Error("Child runtime registry exceeds its read budget.");
  const records = new Array<any>(names.length);
  const files = new Map<any, string>();
  let next = 0;
  let failed = false;
  async function readRecord(index: number) {
    const name = names[index];
    checkBudget();
    const file = await open(
      join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      checkBudget();
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600 ||
        stat.size > 16384
      )
        throw new Error("Unsafe child runtime record.");
      checkBudget();
      const content = await file.readFile("utf8");
      checkBudget();
      const value = JSON.parse(content);
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Unsafe child runtime record.");
      const after = await file.stat();
      if (after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
        throw new Error("Child runtime record changed while reading.");
      records[index] = value;
      files.set(value, name);
    } finally {
      await file.close();
    }
  }
  // Stop scheduling on failure, but drain every opened handle (including close)
  // before rejecting. ReadBudget checks remain inside every per-file read.
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(16, names.length) }, async () => {
      while (!failed && next < names.length) {
        const index = next++;
        try {
          await readRecord(index);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  for (const worker of workers) if (worker.status === "rejected") throw worker.reason;
  snapshotFiles.set(records, files);
  return records;
}

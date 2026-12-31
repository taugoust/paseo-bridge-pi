import * as fs from "node:fs";
import * as path from "node:path";

/** Every directory a bridge publishes operator descriptors into, relative to its base. */
const DESCRIPTOR_DIRECTORIES = ["", "btw", "workflows", "subagents", "managed-archive"];

/**
 * Removes descriptors left by a Pi that was killed before it could revoke them. A descriptor is
 * written only once its socket listens and names that socket, so one whose socket is gone can
 * never be connected through again. A file replaced by a live writer meanwhile is a new inode
 * and stays.
 */
export function pruneOrphanDescriptors(baseDir) {
  let removed = 0;
  for (const subdirectory of DESCRIPTOR_DIRECTORIES) {
    const directory = path.join(baseDir, subdirectory, "operators");
    let names;
    try {
      names = fs.readdirSync(directory);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(directory, name);
      let judged;
      let socketPath;
      try {
        judged = fs.lstatSync(file);
        if (
          !judged.isFile() ||
          (typeof process.getuid === "function" && judged.uid !== process.getuid())
        )
          continue;
        socketPath = JSON.parse(fs.readFileSync(file, "utf8")).socketPath;
      } catch {
        // Gone or mid-replacement: a later start judges it again.
        continue;
      }
      if (typeof socketPath !== "string" || fs.existsSync(socketPath)) continue;
      const current = fs.lstatSync(file, { throwIfNoEntry: false });
      if (current?.ino !== judged.ino || current.dev !== judged.dev) continue;
      try {
        fs.unlinkSync(file);
        removed++;
      } catch (error) {
        // Another starting bridge removed it first.
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  return removed;
}

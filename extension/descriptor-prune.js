import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";

/** Every directory a bridge publishes operator descriptors into, relative to its base. */
const DESCRIPTOR_DIRECTORIES = ["", "btw", "workflows", "subagents", "managed-archive"];

/** Nothing listens on a socket that is gone or refuses. One that doesn't answer may be busy. */
function socketDead(socketPath) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    const settle = (dead) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(dead);
    };
    const timer = setTimeout(() => settle(false), 1000);
    socket.once("connect", () => settle(false));
    socket.once("error", (error) => settle(["ECONNREFUSED", "ENOENT"].includes(error.code)));
  });
}

/**
 * Removes descriptors left by a Pi that was killed before it could revoke them. A descriptor is
 * written only once its socket listens and names that socket, so one whose socket is gone or
 * refuses connections (a killed Pi leaves the socket file behind) can never be used again. A
 * file replaced by a live writer meanwhile is a new inode and stays.
 */
export async function pruneOrphanDescriptors(baseDir) {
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
      if (typeof socketPath !== "string" || !(await socketDead(socketPath))) continue;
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

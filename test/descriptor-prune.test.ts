import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneOrphanDescriptors } from "../extension/descriptor-prune.js";

test("descriptors whose socket is gone are removed, live and unrelated ones stay", async () => {
  const base = await mkdtemp(join(tmpdir(), "descriptor-prune-"));
  const live = join(base, "live.sock");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(live, resolve));
  try {
    const write = async (subdirectory: string, name: string, content: string) => {
      const directory = join(base, subdirectory, "operators");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, name), content, { mode: 0o600 });
    };
    const descriptor = (socketPath: string) => JSON.stringify({ version: 1, socketPath });
    await write("", "dead.json", descriptor(join(base, "gone.sock")));
    await write("", "live.readonly.json", descriptor(live));
    await write("btw", "dead.accounts.json", descriptor(join(base, "gone.sock.btw")));
    await write("workflows", "live.accounts.json", descriptor(live));
    await write("subagents", "dead.accounts.json", descriptor(join(base, "gone.sock.sub")));
    await write("managed-archive", "dead.accounts.json", descriptor(join(base, "gone.archive")));
    // A killed Pi leaves its socket file behind with nothing listening.
    const stale = join(base, "stale.sock");
    const listener = spawn(process.execPath, [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(stale)}, () => console.log("up"))`,
    ]);
    await new Promise((resolve) => listener.stdout.once("data", resolve));
    listener.kill("SIGKILL");
    await new Promise((resolve) => listener.once("exit", resolve));
    await write("", "stale.json", descriptor(stale));
    assert.ok((await stat(stale)).isSocket());
    // Not a descriptor we can judge, and an in-flight temporary file: both stay.
    await write("", "partial.json", "{");
    await write("", "dead.json.123.abc.tmp", descriptor(join(base, "gone.sock")));

    assert.equal(await pruneOrphanDescriptors(base), 5);
    assert.deepEqual((await readdir(join(base, "operators"))).sort(), [
      "dead.json.123.abc.tmp",
      "live.readonly.json",
      "partial.json",
    ]);
    assert.deepEqual(await readdir(join(base, "btw", "operators")), []);
    assert.deepEqual(await readdir(join(base, "workflows", "operators")), ["live.accounts.json"]);
    assert.deepEqual(await readdir(join(base, "subagents", "operators")), []);
    assert.deepEqual(await readdir(join(base, "managed-archive", "operators")), []);
    // A base without descriptor directories is fine.
    assert.equal(await pruneOrphanDescriptors(join(base, "missing")), 0);
  } finally {
    server.close();
    await rm(base, { recursive: true, force: true });
  }
});

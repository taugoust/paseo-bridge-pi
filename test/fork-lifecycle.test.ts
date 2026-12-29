import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { reconcileArchive, registerArchiveHook } from "../plugin/server/fork-lifecycle.ts";
import { processStartToken } from "../plugin/server/fork-runtime.js";
import { terminals } from "../plugin/server/terminal.js";
import { privateTmux } from "./fixtures/private-tmux.ts";

// The owner quits like Pi after accepting a request for its own PID; its pane keeps a shell.
const OWNER = `
const socket = require("node:net").createServer((peer) => peer.once("data", (data) => {
  const accepted = JSON.parse(data).pid === process.pid;
  peer.write(JSON.stringify({ success: accepted }) + "\\n", () => accepted ? process.exit(0) : peer.end());
}));
socket.listen(process.argv[1] + ".archive", () => console.log("ready"));`;

test("archive hook awaits the owner's normal exit and closes its remaining pane", async () => {
  await privateTmux(async ({ root, socket, pane, record }) => {
    const bridgeSocket = path.join(root, "bridge.sock");
    const owner = spawn(process.execPath, ["-e", OWNER, bridgeSocket], { stdio: "pipe" });
    await once(owner.stdout, "data");
    const exited = once(owner, "exit");
    const owned = {
      ...record,
      pid: owner.pid,
      processStartToken: processStartToken(owner.pid),
      bridgeSocket,
    };
    await terminals.tmux.setPaneTags(socket, pane.paneId, {
      "@paseo_pi_agent_pid": String(owner.pid),
      "@paseo_pi_agent_start_token": owned.processStartToken,
    });
    assert.equal(await reconcileArchive("fork", { findRuntimeRecord: () => null }), "unregistered");
    for (const patch of [
      { managed: true },
      { forkCreated: false },
      { runtimeId: "runtime" },
      { lifecycle: "reaped" },
      { pid: process.pid },
      { processStartToken: "boot:1" },
      { presentation: { backend: "hc", socketPath: socket, address: "t1" } },
    ])
      assert.equal(
        await reconcileArchive("fork", { findRuntimeRecord: () => ({ ...owned, ...patch }) }),
        "stale",
      );
    let hook: any;
    registerArchiveHook({ addHook: (_name, handler) => (hook = handler) }, (agentId) =>
      reconcileArchive(agentId, { findRuntimeRecord: () => owned }),
    );
    await hook({ agent: { id: "fork" } });
    await exited;
    await assert.rejects(terminals.tmux.snapshot(socket));
  });
});

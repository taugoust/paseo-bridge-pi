import assert from "node:assert/strict";
import test from "node:test";
import { parseTmuxTarget, tmuxServerIdentity, validateTmuxTarget } from "../shim/tmux-target.js";
import { launchForkTui } from "../shim/tmux-fork.js";
import { terminal } from "../shim/terminal.js";
import { privateTmux } from "./fixtures/private-tmux.ts";

test("explicit target validates real membership and incarnation before allocating", async () => {
  await privateTmux(async ({ root, socket, pane }) => {
    const target = {
      version: 1,
      tmuxSocket: socket,
      tmuxServerId: tmuxServerIdentity(pane.serverProcessId, socket),
      tmuxSessionId: pane.containerPath[0],
      tmuxWindowId: pane.containerPath[1],
      projectId: "project",
      workspaceId: "workspace",
    };
    assert.deepEqual(parseTmuxTarget(JSON.stringify(target)), target);
    for (const patch of [
      { version: 2 },
      { tmuxSocket: "relative" },
      { tmuxSessionId: "name" },
      { tmuxWindowId: "window" },
      { workspaceId: "" },
    ])
      assert.throws(() => parseTmuxTarget(JSON.stringify({ ...target, ...patch })), /Invalid/);
    assert.equal(await validateTmuxTarget(target), target);
    await assert.rejects(validateTmuxTarget({ ...target, tmuxServerId: "stale" }), /incarnation/);
    await assert.rejects(validateTmuxTarget({ ...target, tmuxWindowId: "@999" }), /belong/);
    const launched = await launchForkTui({
      target,
      sourcePane: { socketPath: "/wrong", rootId: "$999", windowId: "@999" },
      placement: "window",
      forkSessionFile: `${root}/fork`,
      socketPath: `${root}/agent.sock`,
      agentId: "fork",
      cwd: root,
      tuiBin: "/bin/sh",
      rpcArgs: ["-c", "exec sleep 60"],
      forkCreated: false,
    });
    const actual = await terminal.inspectPaneDetails(socket, launched.paneId, []);
    assert.deepEqual(actual!.containerPath, pane.containerPath);
  });
});

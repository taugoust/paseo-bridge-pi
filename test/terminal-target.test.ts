import assert from "node:assert/strict";
import test from "node:test";
import { parseTerminalTarget, validateTerminalTarget } from "../shim/terminal-target.js";
import { launchForkTui } from "../shim/fork-launch.js";
import { terminals } from "../plugin/server/terminal.js";
import { privateTmux } from "./fixtures/private-tmux.ts";

test("explicit target validates real membership and incarnation before allocating", async () => {
  await privateTmux(async ({ root, socket, pane }) => {
    const target = {
      version: 1,
      backend: "tmux",
      tmuxSocket: socket,
      tmuxServerId: pane.serverId,
      tmuxSessionId: pane.sessionId,
      tmuxWindowId: pane.containerId,
      projectId: "project",
      workspaceId: "workspace",
    };
    assert.deepEqual(parseTerminalTarget(JSON.stringify(target)), target);
    for (const patch of [{ version: 2 }, { backend: "hc" }])
      assert.throws(() => parseTerminalTarget(JSON.stringify({ ...target, ...patch })), /Invalid/);
    assert.equal(await validateTerminalTarget(target), target);
    await assert.rejects(
      validateTerminalTarget({ ...target, tmuxServerId: "stale" }),
      /incarnation/,
    );
    await assert.rejects(validateTerminalTarget({ ...target, tmuxWindowId: "@999" }), /belong/);
    const launched = await launchForkTui({
      target,
      sourcePane: { server: "/wrong", rootId: "$999", containerId: "@999" },
      placement: "window",
      forkSessionFile: `${root}/fork`,
      socketPath: `${root}/agent.sock`,
      agentId: "fork",
      cwd: root,
      tuiBin: "/bin/sh",
      rpcArgs: ["-c", "exec sleep 60"],
      forkCreated: false,
    });
    const actual = await terminals.tmux.locatePane(socket, launched.paneId);
    assert.deepEqual([actual.sessionId, actual.containerId], [pane.sessionId, pane.containerId]);
  });
});

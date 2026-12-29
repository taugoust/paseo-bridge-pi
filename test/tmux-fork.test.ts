import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTuiArgs,
  findSourcePane,
  killForkPaneForAgent,
  launchForkTui,
  selectForkTuiBin,
} from "../shim/tmux-fork.js";
import { terminal } from "../shim/terminal.js";
import { privateTmux } from "./fixtures/private-tmux.ts";

test("fork arguments remove only generated integration and preserve trust mode", () => {
  assert.deepEqual(
    buildTuiArgs(
      [
        "--mode",
        "rpc",
        "--extension",
        "/tmp/paseo-pi-extension-a/paseo-integration.mjs",
        "--extension=/custom.ts",
        "--no-session",
      ],
      "/new",
    ),
    ["--extension=/custom.ts", "--session", "/new"],
  );
  assert.equal(
    selectForkTuiBin({ tuiKind: "supervised" }, { supervised: "/pi", unsafe: "/unsafe" }),
    "/pi",
  );
  assert.equal(selectForkTuiBin({ tuiKind: "unsafe" }, { unsafe: "/unsafe" }), "/unsafe");
  assert.throws(() => selectForkTuiBin({ tuiKind: "unsafe" }, {}), /no unsafe/);
});

test("real private source, split/window placement and atomic fork cleanup", async () => {
  await privateTmux(async ({ root, socket, pane, record }) => {
    const source = await findSourcePane(record.sessionFile, { runtimeRecord: record });
    assert.equal(source.rootId, pane.containerPath[0]);
    await assert.rejects(
      findSourcePane(record.sessionFile, { runtimeRecord: { ...record, pid: process.pid + 1 } }),
      /stale/,
    );
    await assert.rejects(
      findSourcePane(record.sessionFile, { runtimeRecord: { ...record, tuiKind: null } }),
      /Reload/,
    );
    for (const placement of ["pane", "window"]) {
      const launched = await launchForkTui({
        sourcePane: source,
        placement,
        sourceSessionFile: record.sessionFile,
        forkSessionFile: `${root}/fork.jsonl`,
        cwd: root,
        agentId: "fork",
        socketPath: `${root}/agent.sock`,
        tuiBin: "/bin/sh",
        rpcArgs: ["-c", "exec sleep 60"],
      });
      const actual = await terminal.inspectPaneDetails(socket, launched.paneId, []);
      assert.equal(actual!.containerPath[0], source.rootId);
      assert.equal(actual!.containerPath[1] === source.windowId, placement === "pane");
    }
    assert.equal(
      await killForkPaneForAgent("fork", { runtimeRecord: { ...record, managed: true } }),
      false,
    );
    assert.equal(
      await killForkPaneForAgent("fork", {
        runtimeRecord: { ...record, backend: "hc" },
      }),
      false,
    );
    assert.equal(await killForkPaneForAgent("fork", { runtimeRecord: record }), true);
    assert.equal(await terminal.inspectPaneDetails(socket, record.tmuxPane, []), undefined);
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTuiArgs,
  findSourcePane,
  launchForkTui,
  selectForkTuiBin,
} from "../shim/fork-launch.js";
import { terminals } from "../plugin/server/terminal.js";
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

test("real private source and split/window placement", async () => {
  await privateTmux(async ({ root, socket, pane, record }) => {
    const source = await findSourcePane(record.sessionFile, { runtimeRecord: record });
    assert.equal(source.rootId, pane.sessionId);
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
      const actual = await terminals.tmux.locatePane(socket, launched.paneId);
      assert.equal(actual.sessionId, source.rootId);
      assert.equal(actual.containerId === source.containerId, placement === "pane");
    }
  });
});

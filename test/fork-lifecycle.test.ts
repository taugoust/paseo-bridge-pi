import assert from "node:assert/strict";
import test from "node:test";
import { reconcileForkArchive, registerForkArchiveHook } from "../plugin/server/fork-lifecycle.ts";

test("archive hook delegates the archived agent ID to fork-owned cleanup", async () => {
  let hook: ((event: { agent: { id: string } }) => void | Promise<void>) | undefined;
  let cleaned: string | undefined;
  const dispose = registerForkArchiveHook(
    {
      addHook: (name, handler) => {
        assert.equal(name, "agent.archive.after");
        hook = handler;
        return () => {};
      },
    },
    (agentId) => {
      cleaned = agentId;
    },
  );
  assert.equal(typeof dispose, "function");
  await hook?.({ agent: { id: "agent-1" } });
  assert.equal(cleaned, "agent-1");
});

test("reconcileForkArchive kills a live bridge-owned fork pane", () => {
  const record = {
    agentId: "agent-1",
    forkCreated: true,
    tmuxPane: "%9",
    sessionFile: "/sessions/fork.jsonl",
    tmuxSocket: "/tmp/tmux.sock",
    tuiKind: "supervised",
    pid: 123,
  };
  const calls: string[][] = [];
  assert.equal(
    reconcileForkArchive("agent-1", {
      findRuntimeRecord: () => record,
      spawnSync: ((command: string, args: string[]) => {
        calls.push(args);
        if (args.includes("display-message")) {
          return { status: 0, stdout: "session\t@1\t%9\t123\n", stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      }) as any,
    }),
    "killed",
  );
  assert.deepEqual(
    calls.map((args) => args.slice(0, 3)),
    [
      ["-S", "/tmp/tmux.sock", "display-message"],
      ["-S", "/tmp/tmux.sock", "kill-pane"],
    ],
  );
});

test("reconcileForkArchive leaves ordinary sessions and unowned panes alone", () => {
  assert.equal(reconcileForkArchive("agent-1", { findRuntimeRecord: () => null }), "not-fork");
  const record = {
    agentId: "agent-1",
    forkCreated: true,
    tmuxPane: "%9",
    sessionFile: "/sessions/fork.jsonl",
    tuiKind: "unsafe",
    pid: 123,
  };
  let killed = false;
  assert.equal(
    reconcileForkArchive("agent-1", {
      findRuntimeRecord: () => record,
      spawnSync: ((command: string, args: string[]) => {
        if (args.includes("display-message")) {
          return { status: 0, stdout: "session\t@1\t%9\t999\n", stderr: "" };
        }
        killed = true;
        return { status: 0, stdout: "", stderr: "" };
      }) as any,
    }),
    "stale",
  );
  assert.equal(killed, false);
});

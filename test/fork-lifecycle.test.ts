import assert from "node:assert/strict";
import test from "node:test";
import { reconcileForkArchive } from "../shim/fork-lifecycle.js";
import { registerForkArchiveHook } from "../plugin/server/fork-lifecycle.ts";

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

test("reconcileForkArchive kills only an archived owned fork pane", () => {
  const record = { agentId: "agent-1", forkCreated: true, tmuxPane: "%9" };
  let killed = false;
  assert.equal(
    reconcileForkArchive("agent-1", {
      findRuntimeRecord: () => record,
      killForkPane: (_agentId: string, options: { runtimeRecord: unknown }) => {
        assert.equal(options.runtimeRecord, record);
        killed = true;
        return true;
      },
    }),
    "killed",
  );
  assert.equal(killed, true);
});

test("reconcileForkArchive leaves ordinary sessions and stale fork panes alone", () => {
  assert.equal(reconcileForkArchive("agent-1", { findRuntimeRecord: () => null }), "not-fork");
  assert.equal(
    reconcileForkArchive("agent-1", {
      findRuntimeRecord: () => ({ agentId: "agent-1", forkCreated: true }),
    }),
    "stale",
  );
});

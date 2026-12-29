import assert from "node:assert/strict";
import test from "node:test";
import { reconcileForkArchive, registerForkArchiveHook } from "../plugin/server/fork-lifecycle.ts";
import { privateTmux } from "./fixtures/private-tmux.ts";

test("archive hook awaits cleanup; real managed/foreign/stale panes are refused", async () => {
  let hook: any;
  let finish: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  registerForkArchiveHook(
    {
      addHook: (_name, handler) => {
        hook = handler;
        return () => {};
      },
    },
    () => pending,
  );
  let done = false;
  const called = hook({ agent: { id: "fork" } }).then(() => {
    done = true;
  });
  await Promise.resolve();
  assert.equal(done, false);
  finish!();
  await called;
  await privateTmux(async ({ record }) => {
    assert.equal(await reconcileForkArchive("fork", { findRuntimeRecord: () => null }), "not-fork");
    for (const patch of [
      { managed: true },
      { runtimeId: "runtime" },
      { forkCreated: false },
      { pid: process.pid + 1 },
      { backend: "hc", tmuxPane: undefined },
    ])
      assert.equal(
        await reconcileForkArchive("fork", { findRuntimeRecord: () => ({ ...record, ...patch }) }),
        "stale",
      );
    assert.equal(await reconcileForkArchive("fork", { findRuntimeRecord: () => record }), "killed");
  });
});

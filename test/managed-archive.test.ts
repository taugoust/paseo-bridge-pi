import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BridgeTransport } from "../extension/bridge-transport.ts";
import {
  managedArchiveSocketPath,
  runManagedArchive,
  writeManagedArchiveDescriptor,
} from "../extension/managed-archive.ts";
import { harnessRuntimeMetadata } from "../shim/runtime-registry.js";
import { processStartToken } from "../plugin/server/child-runtime-registry.ts";
import { registerManagedArchiveHook } from "../plugin/server/fork-lifecycle.ts";
import { callBtw } from "../plugin/server/btw-transport.ts";

test("managed archive waits for exact-parent reap, propagates blockers and rejects stale identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "managed-archive-"));
  const home = process.env.HOME;
  process.env.HOME = root;
  const global = globalThis as any;
  const prior = global.__paeManagedArchiveV1;
  const transport = new BridgeTransport("parent-session", join(root, "bridge.sock"));
  let calls = 0,
    release: (() => void) | undefined,
    blocked = true,
    hold = true;
  const identity = {
    version: 1 as const,
    agentId: "parent",
    sessionId: "parent-session",
    runtimeEpoch: transport.operatorEpoch,
    serviceEpoch: "parent-service",
    capability: transport.managedArchiveCapability,
    socketPath: managedArchiveSocketPath(transport.pipePath),
  };
  const expected = {
    sessionId: identity.sessionId,
    serviceEpoch: identity.serviceEpoch,
    taskId: `subagent-task-${"a".repeat(24)}`,
    childId: `subagent-child-${"b".repeat(24)}`,
    attempt: 1,
    runtimeId: "exact-runtime",
    workerEpoch: "c".repeat(32),
  };
  global.__paeManagedArchiveV1 = {
    protocol: 1,
    sessionId: identity.sessionId,
    serviceEpoch: identity.serviceEpoch,
    async archive(input: unknown) {
      assert.deepEqual(input, expected);
      calls++;
      if (blocked) throw new Error("Running owned jobs block reap");
      if (hold)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return { archived: true };
    },
  };
  try {
    transport.bind({
      command: async () => {},
      attached() {},
      detached() {},
      error() {},
      managedArchiveIdentity: () => identity,
      managedArchive: (request) => runManagedArchive(request, identity.sessionId),
    });
    transport.start();
    const base = join(root, ".pi/paseo-bridge"),
      registry = join(base, "runtimes");
    await mkdir(registry, { recursive: true, mode: 0o700 });
    const owner = {
      pid: process.pid,
      processStartToken: processStartToken(process.pid),
      lifecycle: "active",
    };
    const child = {
      ...owner,
      agentId: "child",
      sessionId: "child-session",
      ...harnessRuntimeMetadata({
        PI_HARNESS_RUNTIME_ID: expected.runtimeId,
        PI_HARNESS_PARENT_SESSION_ID: identity.sessionId,
        PI_HARNESS_TASK_ID: expected.taskId,
        PI_HARNESS_CHILD_ID: expected.childId,
        PI_HARNESS_ATTEMPT: "1",
        PI_HARNESS_WORKER_EPOCH: expected.workerEpoch,
      }),
    };
    const put = (name: string, value: unknown) =>
      writeFile(join(registry, name + ".json"), JSON.stringify(value), { mode: 0o600 });
    await put("parent", {
      ...owner,
      agentId: identity.agentId,
      sessionId: identity.sessionId,
      bridgeSocket: transport.pipePath,
    });
    await put("child", child);
    writeManagedArchiveDescriptor(base, identity);
    let hook: any;
    registerManagedArchiveHook({
      addHook: (name, callback) => {
        assert.equal(name, "agent.archive.before");
        hook = callback;
      },
    });
    await hook({ agent: { id: "parent" } });
    assert.equal(calls, 0, "ordinary parent is not sent to managed reap");
    await assert.rejects(hook({ agent: { id: "child" } }));
    assert.equal(calls, 1, "native blocker propagates to awaited before hook");
    for (const patch of [{ workerEpoch: undefined }, { workerEpoch: "d".repeat(32) }]) {
      await put("child", { ...child, ...patch });
      await assert.rejects(hook({ agent: { id: "child" } }));
    }
    await put("child", child);
    for (const descriptor of [
      { ...identity, capability: "0".repeat(64) },
      { ...identity, serviceEpoch: "stale" },
    ])
      await assert.rejects(
        callBtw(descriptor, { operation: "archive", ...expected }, 1000, "managed_archive"),
      );
    assert.equal(calls, 1, "stale identities cannot reach parent authority");
    blocked = false;
    let settled = false;
    const closing = hook({ agent: { id: "child" } }).then(() => {
      settled = true;
    });
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, "archive cannot report success before native reap completes");
    release();
    await closing;
    assert.equal(calls, 2);
    hold = false;
    await put("child", { ...child, lifecycle: "reaped", pid: -1, processStartToken: "exited" });
    await hook({ agent: { id: "child" } });
    assert.equal(calls, 3, "explicit retry of an exited exact child still uses native authority");
    await put("parent", {
      ...owner,
      agentId: identity.agentId,
      sessionId: identity.sessionId,
      processStartToken: "stale",
    });
    await assert.rejects(hook({ agent: { id: "child" } }));
    assert.equal(calls, 3, "dead parent cannot authorize a retry");
  } finally {
    transport.close();
    global.__paeManagedArchiveV1 = prior;
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    await rm(root, { recursive: true, force: true });
  }
});

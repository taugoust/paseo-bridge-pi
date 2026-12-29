import assert from "node:assert/strict";
import fs, { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { BridgeTransport } from "../extension/bridge-transport.ts";
import {
  managedArchiveSocketPath,
  runManagedArchive,
  writeManagedArchiveDescriptor,
} from "../extension/managed-archive.ts";
import { harnessRuntimeMetadata } from "../shim/runtime-registry.js";
import { processStartToken } from "../plugin/server/child-runtime-registry.ts";
import { callBtwOnce } from "../plugin/server/btw-transport.ts";
import { registerManagedArchiveHook } from "../plugin/server/fork-lifecycle.ts";

test("managed archive awaits parent reap, retains normal exits and makes one attempt", async () => {
  const root = await mkdtemp(join(tmpdir(), "managed-archive-"));
  const home = process.env.HOME;
  process.env.HOME = root;
  const global = globalThis as any;
  const prior = global.__paeManagedArchiveV1;
  const transport = new BridgeTransport("parent-session", join(root, "bridge.sock"));
  let calls = 0,
    rotate: (() => void) | undefined,
    blocked = true,
    hold = true;
  const entered = Promise.withResolvers<void>(),
    finished = Promise.withResolvers<void>();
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
  let published = identity;
  global.__paeManagedArchiveV1 = {
    protocol: 1,
    sessionId: identity.sessionId,
    serviceEpoch: identity.serviceEpoch,
    async archive(input: unknown) {
      assert.deepEqual(input, expected);
      calls++;
      rotate?.();
      if (blocked) throw new Error("Running owned jobs block reap");
      if (hold) {
        entered.resolve();
        await finished.promise;
      }
      return { archived: true };
    },
  };
  try {
    transport.bind({
      command: async () => {},
      attached() {},
      detached() {},
      error() {},
      managedArchiveIdentity: () => published,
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
    await assert.rejects(hook({ agent: { id: "child" } }), {
      message: "Running owned jobs block reap",
    });
    assert.equal(calls, 1, "native blocker propagates to awaited before hook");
    await assert.rejects(
      callBtwOnce(
        { ...identity, capability: "0".repeat(64) },
        { operation: "archive", ...expected },
        2_000,
        "managed_archive",
      ),
      { message: "Invalid BTW response" },
    );
    assert.equal(calls, 1, "an unauthenticated request gets only the generic refusal");
    rotate = () => (published = { ...identity, capability: "0".repeat(64) });
    await assert.rejects(hook({ agent: { id: "child" } }), {
      message: "Control operation failed. Refresh before retrying",
    });
    assert.equal(calls, 2, "a refusal after the capability rotates stays generic");
    rotate = undefined;
    published = identity;
    await put("child", { ...child, workerEpoch: undefined });
    await assert.rejects(hook({ agent: { id: "child" } }));
    assert.equal(calls, 2, "missing launch epoch cannot reach parent authority");
    await put("child", child);
    blocked = false;
    let settled = false;
    const closing = hook({ agent: { id: "child" } }).then(() => {
      settled = true;
    });
    await entered.promise;
    assert.equal(settled, false, "archive cannot report success before native reap completes");
    finished.resolve();
    await closing;
    assert.equal(calls, 3);
    hold = false;
    // Exercise the same retirement function session_shutdown uses on a real normal exit.
    const childFile = join(registry, "child.json"),
      ordinaryFile = join(registry, "ordinary.json");
    const exiting = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import fs from "node:fs";
      import { retireRuntimeRecord, processStartToken } from ${JSON.stringify(new URL("../shim/runtime-registry.js", import.meta.url).href)};
      const record = { ...${JSON.stringify(child)}, pid: process.pid, processStartToken: processStartToken() };
      fs.writeFileSync(${JSON.stringify(childFile)}, JSON.stringify(record), { mode: 0o600 });
      fs.writeFileSync(${JSON.stringify(ordinaryFile)}, JSON.stringify({ ...record, managed: false, runtimeId: null }), { mode: 0o600 });
      process.on("exit", () => { retireRuntimeRecord(${JSON.stringify(childFile)}); retireRuntimeRecord(${JSON.stringify(ordinaryFile)}); });
    `,
      ],
      { env: { HOME: root }, stdio: "inherit" },
    );
    assert.deepEqual(await once(exiting, "exit"), [0, null]);
    const retained = JSON.parse(await readFile(childFile, "utf8"));
    assert.equal(retained.pid, exiting.pid);
    assert.deepEqual(retained, {
      ...child,
      pid: retained.pid,
      processStartToken: retained.processStartToken,
    });
    await assert.rejects(readFile(ordinaryFile), { code: "ENOENT" });
    await hook({ agent: { id: "child" } });
    assert.equal(
      calls,
      4,
      "normal exit retains exact unreaped identity for explicit parent archive",
    );
    let attempts = 0;
    const lstat = fs.lstat;
    const statMock = mock.method(fs, "lstat", async (...args: Parameters<typeof lstat>) => {
      if (args[0] === identity.socketPath) {
        attempts++;
        throw Object.assign(new Error("Missing endpoint"), { code: "ENOENT" });
      }
      return lstat(...args);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(hook({ agent: { id: "child" } }));
      assert.equal(attempts, 1, "archive never retries a missing endpoint automatically");
    } finally {
      statMock.mock.restore();
      syncBuiltinESMExports();
    }
    await put("parent", {
      ...owner,
      agentId: identity.agentId,
      sessionId: identity.sessionId,
      processStartToken: "stale",
    });
    await assert.rejects(hook({ agent: { id: "child" } }));
    assert.equal(calls, 4, "dead parent cannot authorize a retry");
  } finally {
    transport.close();
    global.__paeManagedArchiveV1 = prior;
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    await rm(root, { recursive: true, force: true });
  }
});

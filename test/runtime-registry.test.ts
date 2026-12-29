import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  assertNoLiveRuntimeOwner,
  claimRuntimeLaunch,
  harnessRuntimeMetadata,
  markPaseoAgentPane,
  clearPaseoAgentPane,
  validRuntimeReapingEvent,
  assertRuntimeNotReaped,
  matchingRuntimeRecords,
  processStartToken,
  resolveTmuxIdentity,
  runtimeOwnerMayBeAlive,
} from "../shim/runtime-registry.js";
import { killForkPaneForAgent } from "../shim/tmux-fork.js";
import { privateTmux } from "./fixtures/private-tmux.ts";
import { terminal } from "../shim/terminal.js";

const record = {
  sessionFile: "/project/session.jsonl",
  agentId: "agent",
  pid: 123,
  processStartToken: "boot:1",
};
test("live owner blocks fallback; missing/reused process permits it", () => {
  const live = { records: [record], kill() {}, processStartToken: () => "boot:1" };
  assert.throws(
    () => assertNoLiveRuntimeOwner(record.sessionFile, live),
    /Refusing to launch a second Pi/,
  );
  assert.doesNotThrow(() =>
    assertNoLiveRuntimeOwner(record.sessionFile, { ...live, ignorePid: 123 }),
  );
  assert.doesNotThrow(() =>
    assertNoLiveRuntimeOwner(record.sessionFile, { ...live, processStartToken: () => "boot:2" }),
  );
  assert.doesNotThrow(() =>
    assertNoLiveRuntimeOwner(record.sessionFile, {
      ...live,
      kill() {
        throw Object.assign(new Error(), { code: "ESRCH" });
      },
    }),
  );
});
test("unknown identity and permission failure are conservative", () => {
  assert.equal(
    runtimeOwnerMayBeAlive(record, {
      kill() {
        throw Object.assign(new Error(), { code: "EPERM" });
      },
    }),
    true,
  );
  assert.equal(runtimeOwnerMayBeAlive({ pid: 0 }), true);
  assert.equal(runtimeOwnerMayBeAlive(record, { kill() {}, processStartToken: () => null }), true);
  assert.equal(
    runtimeOwnerMayBeAlive({ pid: 123 }, { kill() {}, processStartToken: () => "new" }),
    true,
  );
});
test("discovery matches agent alias or canonical path", () => {
  assert.deepEqual(matchingRuntimeRecords("/project/./session.jsonl", null, [record]), [record]);
  assert.deepEqual(matchingRuntimeRecords("/different", "agent", [record]), [record]);
  assert.deepEqual(matchingRuntimeRecords("/different", "other", [record]), []);
});
test("harness metadata explicitly allowlists non-secret fields", () => {
  const metadata = harnessRuntimeMetadata({
    PI_HARNESS_RUNTIME_ID: "runtime",
    PI_HARNESS_TASK_ID: "task",
    PI_HARNESS_CONTROL_TOKEN: "secret",
  });
  assert.equal(metadata.managed, true);
  assert.equal(metadata.taskId, "task");
  assert.equal(JSON.stringify(metadata).includes("secret"), false);
  assert.equal(harnessRuntimeMetadata({}).managed, false);
});
test("real canonical placement and atomic owner tuple publication/release", async () => {
  await privateTmux(async ({ root, socket, record }) => {
    const alias = path.join(root, "alias");
    fs.symlinkSync(socket, alias);
    const placement = await resolveTmuxIdentity({
      TMUX: `${alias},1,0`,
      TMUX_PANE: record.tmuxPane,
    });
    assert.equal(placement.tmuxSocket, socket);
    assert.ok(placement.tmuxServerId);
    assert.equal(await markPaseoAgentPane(placement, "agent"), true);
    assert.equal(await clearPaseoAgentPane(placement, "other"), false);
    assert.equal(
      (await terminal.inspectPaneDetails(socket, record.tmuxPane, ["@paseo_agent_id"]))!.tags[
        "@paseo_agent_id"
      ],
      "agent",
    );
    assert.equal(
      await clearPaseoAgentPane(placement, "agent", undefined, {
        pid: process.pid,
        startToken: "wrong:1",
      }),
      false,
    );
    assert.equal(await clearPaseoAgentPane(placement, "agent"), true);
    assert.equal(
      (await terminal.inspectPaneDetails(socket, record.tmuxPane, ["@paseo_agent_id"]))!.tags[
        "@paseo_agent_id"
      ],
      "",
    );
    assert.equal(await markPaseoAgentPane(placement, null), true);
    assert.equal(await clearPaseoAgentPane(placement, null), true);
    assert.equal(await markPaseoAgentPane({ backend: "hc" }, "agent"), false);
    assert.equal(await clearPaseoAgentPane({ backend: "hc" }, "agent"), false);
    await terminal.setPaneTags(socket, record.tmuxPane, { "@pi_infrastructure": "1" });
    assert.equal(
      (await resolveTmuxIdentity({ TMUX: `${socket},1,0`, TMUX_PANE: record.tmuxPane }))
        .infrastructure,
      true,
    );
    assert.deepEqual(await resolveTmuxIdentity({}), {});
  });
});
test("managed children are never reaped by fork archive cleanup", async () => {
  assert.equal(
    await killForkPaneForAgent("agent", {
      runtimeRecord: { ...record, forkCreated: true, managed: true },
      spawnSync() {
        throw new Error("must not touch tmux");
      },
    }),
    false,
  );
});
test("shim fails closed with a live owner and unavailable socket without spawning Pi", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-owner-test-"));
  try {
    const directory = path.join(home, ".pi", "paseo-bridge", "runtimes");
    fs.mkdirSync(directory, { recursive: true });
    const sessionFile = path.join(home, "session.jsonl");
    fs.writeFileSync(
      path.join(directory, "owner.json"),
      JSON.stringify({
        sessionFile,
        pid: process.pid,
        managed: true,
        bridgeSocket: path.join(home, "missing.sock"),
      }),
    );
    const shim = fileURLToPath(new URL("../shim/pi-paseo-shim.js", import.meta.url));
    const result = spawnSync(process.execPath, [shim, "--mode", "rpc", "--session", sessionFile], {
      env: {
        ...process.env,
        HOME: home,
        XDG_RUNTIME_DIR: home,
        PI_REAL_BIN: "/must-not-be-launched",
        PASEO_AGENT_ID: "",
      },
      input: "",
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Refusing to launch a second Pi/);
    assert.doesNotMatch(result.stderr, /failed to spawn/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
test("allocation claims reject concurrent and unresolved launches", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pi-launch-claim-"));
  try {
    const release = claimRuntimeLaunch("agent", directory);
    assert.throws(() => claimRuntimeLaunch("agent", directory), /already pending or unresolved/);
    release();
    const releaseAgain = claimRuntimeLaunch("agent", directory);
    releaseAgain();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test("dead managed ownership is unresolved, not automatic revival authority", () => {
  assert.throws(
    () =>
      assertNoLiveRuntimeOwner(record.sessionFile, {
        records: [{ ...record, managed: true }],
        kill() {
          throw Object.assign(new Error(), { code: "ESRCH" });
        },
      }),
    /unresolved managed/,
  );
});
test("reaping events require exact trusted task, attempt, runtime, child and bounded worker epoch", () => {
  const env = {
    PI_HARNESS_RUNTIME_ID: "runtime",
    PI_HARNESS_CHILD_ID: "child",
    PI_HARNESS_TASK_ID: "task",
    PI_HARNESS_ATTEMPT: "2",
  };
  const event = {
    runtimeId: "runtime",
    taskId: "task",
    childId: "child",
    attempt: 2,
    workerEpoch: "a".repeat(32),
  };
  assert.equal(validRuntimeReapingEvent(event, env), true);
  assert.equal(
    validRuntimeReapingEvent({ ...event, attempt: 1 }, env),
    false,
    "stale attempts cannot seal the current runtime",
  );
  for (const value of [
    null,
    [],
    {},
    { ...event, runtimeId: "other" },
    { ...event, taskId: "other" },
    { ...event, childId: "other" },
    { ...event, workerEpoch: "bad" },
    { ...event, controlToken: "secret" },
  ]) {
    assert.equal(validRuntimeReapingEvent(value, env), false);
  }
  assert.equal(validRuntimeReapingEvent(event, {}), false);
});
test("reaped records reject attachment and fallback, even for the current PID", () => {
  const reaped = { ...record, pid: process.pid, lifecycle: "reaped", managed: true };
  assert.throws(() => assertRuntimeNotReaped([reaped]), /explicitly reaped/);
  assert.throws(
    () =>
      assertNoLiveRuntimeOwner(record.sessionFile, { records: [reaped], ignorePid: process.pid }),
    /explicitly reaped/,
  );
  assert.doesNotThrow(() => assertRuntimeNotReaped([{ ...record, lifecycle: "active" }]));
});

import assert from "node:assert/strict";
import test from "node:test";
import * as net from "node:net";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { accountControlsSocketPath } from "../extension/account-controls-operator.js";
import { permissionGateOperatorSocketPath } from "../extension/permission-gate-operator.js";

// A deploy changes the bridge's store path and /reload loads the new copy. The
// retained transport must stop serving endpoints with the old copy's code.
const extension = fileURLToPath(new URL("../extension/", import.meta.url));
const OLD_MARKER = "Served by the old bridge module";

async function loadModules(root: string) {
  const copies: Record<string, string> = {};
  for (const name of ["old", "new"]) {
    const directory = join(root, name);
    await cp(extension, join(directory, "extension"), { recursive: true });
    await writeFile(join(directory, "package.json"), '{"type":"module"}\n');
    copies[name] = join(directory, "extension", "bridge-transport.ts");
  }
  // The old copy predates the EPIPE fix (#101) and marks its rejections, so a
  // request shows which module's connection callback answered it.
  let legacy = await readFile(copies.old, "utf8");
  const timeout = "      socket.setTimeout(10_000, () => socket.destroy());\n";
  for (const [current, previous] of [
    [`      socket.on("error", (error) => this.callbacks?.error(error));\n${timeout}`, timeout],
    ["          if (socket.destroyed || !socket.writable) return;\n", ""],
    [
      'throw new Error("Account-controls authentication failed");',
      `throw new Error(${JSON.stringify(OLD_MARKER)});`,
    ],
  ]) {
    assert.ok(legacy.includes(current), "old module fixture is out of date");
    legacy = legacy.replace(current, previous);
  }
  await writeFile(copies.old, legacy);
  return {
    old: await import(pathToFileURL(copies.old).href),
    fresh: await import(pathToFileURL(copies.new).href),
  };
}

function request(socketPath: string, frame: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString();
      if (data.includes("\n")) {
        socket.destroy();
        resolve(JSON.parse(data));
      }
    });
    socket.once("error", reject);
    socket.once("connect", () => socket.write(`${JSON.stringify(frame)}\n`));
  });
}

async function listening(server: net.Server) {
  if (!server.listening) await once(server, "listening");
}

test("a reload after a deploy serves every endpoint from the new module and keeps the controller", async () => {
  const root = await mkdtemp(join(tmpdir(), "bridge-reload-handoff-"));
  const pipe = join(root, "bridge.sock");
  const { old, fresh } = await loadModules(root);
  const transport = new old.BridgeTransport("session", pipe);
  const reported: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  let slow = false;
  const callbacks = (owner: string) => ({
    command: async (cmd: any) => transport.send({ id: cmd.id, owner }),
    attached() {},
    detached() {},
    error: (error: unknown) =>
      reported.push((error as NodeJS.ErrnoException).code ?? String(error)),
    permissionGateOperator: () => undefined,
    accountControlsIdentity: () => identity(),
    accountControls: async () => {
      if (slow) {
        started();
        await gate;
      }
      return { owner };
    },
  });
  const identity = () => ({
    agentId: "agent",
    sessionId: "session",
    runtimeEpoch: transport.operatorEpoch,
    serviceEpoch: "service",
    capability: transport.accountControlsCapability,
  });
  const frame = (operation: string, capability = identity().capability) => ({
    v: 1,
    type: "account_controls",
    id: operation,
    ...identity(),
    capability,
    request: { operation, sessionId: "session", providerId: "openai-codex" },
  });
  let controller: net.Socket | undefined;
  try {
    transport.bind(callbacks("old"));
    transport.start();
    controller = net.connect(pipe);
    await once(controller, "connect");
    const servers = () => ({
      snapshot: (transport as any).snapshotServer,
      operator: (transport as any).operatorServer,
      readonly: (transport as any).readonlyServer,
      foregroundTasks: (transport as any).foregroundTasksServer,
      accountControls: (transport as any).accountControlsServer,
      btw: (transport as any).btwEndpoint,
      workflows: (transport as any).workflowsEndpoint,
      subagentRouting: (transport as any).subagentRoutingEndpoint,
    });
    await listening(servers().accountControls);
    const before = servers();
    const accounts = accountControlsSocketPath(pipe);
    const stale = await request(accounts, frame("snapshot", "0".repeat(64)));
    assert.equal(stale.error, OLD_MARKER, "the old module serves before the reload");

    old.retainBridgeForReload(transport, "agent", false);
    const retained = await fresh.takeBridgeAfterReload("session");
    assert.equal(retained?.transport, transport);
    transport.bind(callbacks("new"));
    const after = servers();
    for (const [name, server] of Object.entries(before))
      assert.notEqual(after[name as keyof typeof after], server, `${name} was recreated`);
    await listening(after.accountControls);
    await listening(after.operator);

    const rejected = await request(accounts, frame("snapshot", "0".repeat(64)));
    assert.equal(rejected.success, false);
    assert.notEqual(rejected.error, OLD_MARKER, "the new module serves after the reload");
    assert.deepEqual((await request(accounts, frame("snapshot"))).data, { owner: "new" });
    const operator = await request(permissionGateOperatorSocketPath(pipe), {});
    assert.equal(operator.success, false, "the operator endpoint answers again");

    // The crash from #101. A hangup during a request must not kill Pi.
    const client = net.connect(accounts);
    await once(client, "connect");
    slow = true;
    client.write(`${JSON.stringify(frame("snapshot"))}\n`);
    await running;
    const [server] = (transport as any).accountControlsSockets as Set<net.Socket>;
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    server.destroy(epipe);
    client.destroy();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(reported, ["EPIPE"]);

    // The Paseo controller connection survived and now reaches the new callbacks.
    const reply = once(controller, "data");
    controller.write('{"id":7,"type":"get_state"}\n');
    assert.deepEqual(JSON.parse((await reply)[0].toString()), { id: 7, owner: "new" });
    assert.equal(transport.connected, true);
  } finally {
    controller?.destroy();
    fresh.discardRetainedBridge();
    transport.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a reload lets an open request on an old endpoint finish, then destroys it", async () => {
  const root = await mkdtemp(join(tmpdir(), "bridge-reload-drain-"));
  const pipe = join(root, "bridge.sock");
  const { old, fresh } = await loadModules(root);
  const transport = new old.BridgeTransport("session", pipe);
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const identity = {
    agentId: "agent",
    sessionId: "session",
    runtimeEpoch: transport.operatorEpoch,
    serviceEpoch: "service",
    capability: transport.accountControlsCapability,
  };
  transport.bind({
    command: async () => {},
    attached() {},
    detached() {},
    error() {},
    accountControlsIdentity: () => identity,
    accountControls: async () => {
      started();
      await new Promise(() => {});
    },
  });
  transport.start();
  try {
    await listening((transport as any).accountControlsServer);
    const client = net.connect(accountControlsSocketPath(pipe));
    client.on("error", () => {});
    await once(client, "connect");
    const closed = once(client, "close");
    client.write(
      `${JSON.stringify({ v: 1, type: "account_controls", id: "r", ...identity, request: { operation: "snapshot", sessionId: "session", providerId: "openai-codex" } })}\n`,
    );
    await running;
    old.retainBridgeForReload(transport, "agent", false);
    const begun = Date.now();
    let taken = false;
    const take = fresh.takeBridgeAfterReload("session", 150).then((value: unknown) => {
      taken = true;
      return value;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(taken, false, "the reload waits for the open request");
    assert.equal(client.destroyed, false);
    assert.ok(await take);
    await closed;
    assert.ok(Date.now() - begun < 2_000, "the wait is bounded");
  } finally {
    fresh.discardRetainedBridge();
    transport.close();
    await rm(root, { recursive: true, force: true });
  }
});

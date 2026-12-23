import assert from "node:assert/strict";
import test from "node:test";
import * as net from "node:net";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeTransport } from "../extension/bridge-transport.ts";
import { accountControlsSocketPath } from "../extension/account-controls-operator.js";

test("account-controls private socket authenticates separate capability and rechecks identity after operation", async () => {
  const root = await mkdtemp(join(tmpdir(), "accounts-socket-")),
    pipe = join(root, "bridge.sock"),
    transport = new BridgeTransport("session-file", pipe);
  const identity = {
    agentId: "agent",
    sessionId: "session",
    runtimeEpoch: transport.operatorEpoch,
    serviceEpoch: "service",
    capability: transport.accountControlsCapability,
  };
  let calls = 0;
  transport.bind({
    command: async () => {},
    attached() {},
    detached() {},
    error() {},
    accountControlsIdentity: () => identity,
    accountControls: async (request) => {
      calls++;
      return { request };
    },
  });
  transport.start();
  try {
    const socket = net.connect(accountControlsSocketPath(pipe));
    await once(socket, "connect");
    const response = await new Promise<any>((resolve, reject) => {
      let data = "";
      socket.on("data", (c) => {
        data += c.toString();
        if (data.includes("\n")) resolve(JSON.parse(data));
      });
      socket.once("error", reject);
      socket.write(
        `${JSON.stringify({ v: 1, type: "account_controls", id: "r1", capability: identity.capability, agentId: identity.agentId, sessionId: identity.sessionId, runtimeEpoch: identity.runtimeEpoch, serviceEpoch: identity.serviceEpoch, request: { operation: "snapshot", sessionId: identity.sessionId, providerId: "openai-codex" } })}\n`,
      );
    });
    assert.equal(response.success, true);
    assert.equal(response.data.request.operation, "snapshot");
    assert.equal(calls, 1);
    socket.destroy();
  } finally {
    transport.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a write error on an account-controls connection is reported, not thrown", async () => {
  const root = await mkdtemp(join(tmpdir(), "accounts-socket-")),
    pipe = join(root, "bridge.sock"),
    transport = new BridgeTransport("session-file", pipe);
  const identity = {
    agentId: "agent",
    sessionId: "session",
    runtimeEpoch: transport.operatorEpoch,
    serviceEpoch: "service",
    capability: transport.accountControlsCapability,
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const reported: string[] = [];
  transport.bind({
    command: async () => {},
    attached() {},
    detached() {},
    error: (error) => reported.push((error as NodeJS.ErrnoException).code ?? String(error)),
    accountControlsIdentity: () => identity,
    accountControls: async () => {
      started();
      await gate;
      return { ok: true };
    },
  });
  transport.start();
  try {
    const client = net.connect(accountControlsSocketPath(pipe));
    await once(client, "connect");
    client.write(
      `${JSON.stringify({ v: 1, type: "account_controls", id: "r1", capability: identity.capability, agentId: identity.agentId, sessionId: identity.sessionId, runtimeEpoch: identity.runtimeEpoch, serviceEpoch: identity.serviceEpoch, request: { operation: "snapshot", sessionId: identity.sessionId, providerId: "openai-codex" } })}\n`,
    );
    await running;
    // The client has gone away and the reply write fails, as in the crash.
    const [server] = (transport as unknown as { accountControlsSockets: Set<net.Socket> })
      .accountControlsSockets;
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    assert.doesNotThrow(() => server.destroy(epipe));
    client.destroy();
    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(reported, ["EPIPE"]);
  } finally {
    transport.close();
    await rm(root, { recursive: true, force: true });
  }
});

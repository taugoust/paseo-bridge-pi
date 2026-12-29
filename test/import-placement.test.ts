import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import { resolveRuntimePlacement } from "../extension/runtime-placement.ts";
import { jobTerminalId } from "../extension/job-terminal.ts";
import { hcTerminalId, herdrProjectId, herdrWorkspaceId } from "@taugoust/pi-terminal/presentation";
import {
  findImportedPiAgent,
  paseoImportArgs,
  retryableWorkspaceImportFailure,
  workspaceIdForPlacement,
} from "../extension/import-placement.ts";

const placement = {
  tmuxSocket: "/run/user/1000/tmux.sock",
  tmuxServerId: "12:345:678",
  tmuxWindowId: "@9",
};
test("topology import passes the server deterministic workspace from actual placement", () => {
  const expected =
    "wks_tmux_" +
    createHash("sha256")
      .update(
        JSON.stringify([placement.tmuxSocket, placement.tmuxServerId, placement.tmuxWindowId]),
      )
      .digest("hex")
      .slice(0, 24);
  assert.equal(workspaceIdForPlacement(placement), expected);
  assert.deepEqual(
    paseoImportArgs({
      sessionFile: "/session.jsonl",
      cwd: "/repo",
      host: "host",
      topology: true,
      placement,
    }),
    [
      "import",
      "--provider",
      "pi",
      "/session.jsonl",
      "--cwd",
      "/repo",
      "--json",
      "--workspace-id",
      expected,
      "--host",
      "host",
    ],
  );
  assert.notEqual(workspaceIdForPlacement({ ...placement, tmuxWindowId: "@10" }), expected);
  assert.notEqual(workspaceIdForPlacement({ ...placement, tmuxServerId: "12:999:678" }), expected);
});
test("non-topology imports preserve legacy arguments; missing live topology fails closed", () => {
  assert.deepEqual(
    paseoImportArgs({ sessionFile: "/s", cwd: "/c", topology: false, placement: {} }),
    ["import", "--provider", "pi", "/s", "--cwd", "/c", "--json"],
  );
  assert.throws(
    () => paseoImportArgs({ sessionFile: "/s", cwd: "/c", topology: true, placement: {} }),
    /Current tmux workspace identity is unavailable/,
  );
});
test("hc manifest host wins, exact tab import and passive job links survive viewer close", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-hc-"));
  const socket = path.join(root, "herdr.sock"),
    alias = path.join(root, "alias");
  let tab = "tab-1",
    closed = false;
  const server = createServer((peer) =>
    peer.once("data", (data) => {
      const request = JSON.parse(String(data));
      peer.end(
        JSON.stringify(
          closed
            ? { error: { code: "pane_not_found", message: "closed" } }
            : { result: { pane: { workspace_id: "project", tab_id: tab, pane_id: "viewer" } } },
        ) + "\n",
      );
      assert.equal(request.method, "pane.get");
      assert.equal(request.params.pane_id, "viewer");
    }),
  );
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    fs.symlinkSync(socket, alias);
    const inode = fs.statSync(socket, { bigint: true }).ino.toString();
    const manifest = path.join(root, "manifest.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        runtimeId: "runtime",
        controlToken: "secret",
        placement: {
          backend: "hc",
          socketPath: alias,
          paneId: "t1",
          windowId: tab,
          herdr: {
            socketPath: alias,
            socketInode: inode,
            workspaceId: "project",
            paneId: "viewer",
          },
        },
      }),
    );
    const env = {
      PI_TUI_WORKER_MANIFEST: manifest,
      PI_HARNESS_RUNTIME_ID: "runtime",
      TMUX: "/wrong,1,0",
      TMUX_PANE: "%99",
      HC_SOCKET: "/wrong-core",
    };
    const current = await resolveRuntimePlacement(env);
    assert.equal(current.presentation!.socketPath, socket);
    assert.equal(current.presentation!.address, "t1");
    assert.equal(current.presentation!.herdr!.paneId, "viewer");
    assert.equal(JSON.stringify(current).includes("secret"), false);
    const herdr = current.presentation!.herdr!;
    assert.equal(current.projectId, herdrProjectId(herdr));
    assert.equal(current.workspaceId, herdrWorkspaceId(herdr));
    assert.equal(
      paseoImportArgs({ sessionFile: "/s", cwd: root, topology: false, placement: current }).at(-1),
      current.workspaceId,
    );
    assert.throws(
      () =>
        paseoImportArgs({
          sessionFile: "/s",
          cwd: root,
          topology: false,
          placement: { backend: "hc" },
        }),
      /Refusing/,
    );
    assert.equal(
      retryableWorkspaceImportFailure(1, `Workspace not found: ${current.workspaceId}`),
      true,
    );
    const id = "job-" + "a".repeat(24),
      jobs = path.join(root, "jobs");
    fs.mkdirSync(path.join(jobs, id), { recursive: true });
    fs.writeFileSync(
      path.join(jobs, id, "launch.json"),
      JSON.stringify({ presentation: current.presentation }),
    );
    const terminalId = jobTerminalId(id, jobs);
    assert.equal(terminalId, hcTerminalId(current.presentation!));
    tab = "tab-2";
    const moved = await resolveRuntimePlacement(env, current);
    assert.notEqual(moved.workspaceId, current.workspaceId);
    assert.equal(moved.projectId, current.projectId);
    assert.equal(hcTerminalId(moved.presentation!), terminalId);
    closed = true;
    assert.deepEqual(await resolveRuntimePlacement(env, moved), moved);
    assert.equal(jobTerminalId(id, jobs), terminalId);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an import race adopts only the exact existing unarchived Pi handle", async () => {
  const calls: Array<string | undefined> = [];
  const result = await findImportedPiAgent("/private/session.jsonl", async (cursor) => {
    calls.push(cursor);
    return cursor
      ? {
          entries: [
            {
              agent: {
                id: "existing",
                provider: "pi",
                persistence: { nativeHandle: "/private/session.jsonl" },
              },
            },
          ],
          pageInfo: { hasMore: false, nextCursor: null },
        }
      : {
          entries: [
            {
              agent: {
                id: "foreign",
                provider: "pi",
                persistence: { nativeHandle: "/other/session.jsonl" },
              },
            },
            {
              agent: {
                id: "wrong-provider",
                provider: "claude",
                persistence: { nativeHandle: "/private/session.jsonl" },
              },
            },
            {
              agent: {
                id: "archived",
                provider: "pi",
                archivedAt: "2026-01-01",
                persistence: { nativeHandle: "/private/session.jsonl" },
              },
            },
          ],
          pageInfo: { hasMore: true, nextCursor: "next" },
        };
  });
  assert.equal(result, "existing");
  assert.deepEqual(calls, [undefined, "next"]);
});

test("ambiguous or incomplete agent inventories cannot retarget a Pi session", async () => {
  const entries = ["one", "two"].map((id) => ({
    agent: {
      id,
      provider: "pi",
      persistence: { nativeHandle: "/session" },
    },
  }));
  assert.equal(
    await findImportedPiAgent("/session", async () => ({
      entries,
      pageInfo: { hasMore: false, nextCursor: null },
    })),
    undefined,
  );
  assert.equal(
    await findImportedPiAgent("/missing", async () => ({
      entries,
      pageInfo: { hasMore: false, nextCursor: null },
    })),
    undefined,
  );
  await assert.rejects(
    findImportedPiAgent("/session", async () => ({
      entries: [],
      pageInfo: { hasMore: true, nextCursor: "repeated" },
    })),
  );
});

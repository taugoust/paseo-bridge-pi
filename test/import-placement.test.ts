import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import { resolveRuntimePlacement } from "../extension/runtime-placement.ts";
import { jobTerminals } from "../extension/job-terminal.ts";
import {
  hcTerminalId,
  herdrProjectId,
  herdrWorkspaceId,
  presentationTerminalId,
} from "@taugoust/pi-terminal/presentation";
import {
  findImportedPiAgent,
  paseoImportArgs,
  retryableWorkspaceImportFailure,
} from "../extension/import-placement.ts";

test("topology import names the projected workspace; missing identity fails closed", () => {
  const workspaceId = `wks_tmux_${"a".repeat(24)}`;
  const input = { sessionFile: "/s", cwd: "/c", topology: true };
  assert.deepEqual(
    paseoImportArgs({ ...input, host: "host", placement: { workspaceId } }).slice(-4),
    ["--workspace-id", workspaceId, "--host", "host"],
  );
  assert.deepEqual(paseoImportArgs({ ...input, topology: false, placement: {} }), [
    "import",
    "--provider",
    "pi",
    "/s",
    "--cwd",
    "/c",
    "--json",
  ]);
  assert.throws(
    () => paseoImportArgs({ ...input, placement: {} }),
    /workspace identity is unavailable/,
  );
});
test("hc manifest host wins, native Herdr root projects its tab, job links follow the viewer", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-hc-"));
  const socket = path.join(root, "herdr.sock"),
    alias = path.join(root, "alias");
  let tab = "tab-1",
    closed = false;
  const pane = () => ({
    workspace_id: "project",
    tab_id: tab,
    pane_id: "viewer",
    terminal_id: "term_1",
  });
  // The job viewer is observed as Paseo sees it in the shared VM: a native pane without hc.
  const replies: Record<string, () => object> = {
    "pane.get": () =>
      closed
        ? { error: { code: "pane_not_found", message: "closed" } }
        : { result: { pane: pane() } },
    "session.snapshot": () => ({
      result: {
        snapshot: {
          workspaces: [{ workspace_id: "project", label: "project" }],
          tabs: [{ tab_id: tab, workspace_id: "project", label: "tab" }],
          panes: closed ? [] : [pane()],
        },
      },
    }),
    "layout.export": () => ({ result: { layout: { root: { type: "pane", pane_id: "viewer" } } } }),
    "pane.process_info": () => ({ result: { process_info: { shell_pid: null } } }),
  };
  const server = createServer((peer) =>
    peer.once("data", (data) => {
      const request = JSON.parse(String(data));
      peer.end(JSON.stringify(replies[request.method]!()) + "\n");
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
      PASEO_TERMINAL_TOPOLOGY: "1",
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
      paseoImportArgs({ sessionFile: "/s", cwd: root, topology: true, placement: current }).at(-1),
      current.workspaceId,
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
    const terminalId = await jobTerminals(jobs)(id);
    const nativeEnv = { HERDR_SOCKET_PATH: alias, HERDR_PANE_ID: "viewer" };
    const native = await resolveRuntimePlacement({ ...nativeEnv, PASEO_TERMINAL_TOPOLOGY: "1" });
    for (const source of [env, nativeEnv])
      assert.deepEqual(
        paseoImportArgs({
          sessionFile: "/s",
          cwd: root,
          topology: false,
          placement: await resolveRuntimePlacement({ ...source, PASEO_TERMINAL_TOPOLOGY: "0" }),
        }),
        ["import", "--provider", "pi", "/s", "--cwd", root, "--json"],
      );
    assert.deepEqual(native.presentation, { ...herdr, terminalId: "term_1" });
    assert.equal(native.workspaceId, current.workspaceId);
    assert.equal(native.projectId, current.projectId);
    assert.equal(presentationTerminalId(native.presentation!)?.startsWith("trm_herdr_"), true);
    assert.equal(terminalId, presentationTerminalId(native.presentation!));
    tab = "tab-2";
    const moved = await resolveRuntimePlacement(env, current);
    assert.notEqual(moved.workspaceId, current.workspaceId);
    assert.equal(moved.projectId, current.projectId);
    assert.equal(hcTerminalId(moved.presentation!), hcTerminalId(current.presentation!));
    closed = true;
    assert.deepEqual(await resolveRuntimePlacement(env, moved), moved);
    assert.equal(await jobTerminals(jobs)(id), undefined);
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

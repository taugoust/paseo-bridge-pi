import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const shim = fileURLToPath(new URL("../shim/pi-paseo-shim.js", import.meta.url));

test("shim tombstone releases completed worktree cwd and keeps its RPC mirror", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-tombstone-"));
  const worktree = path.join(root, "completed-worktree");
  const runtime = path.join(root, "runtime");
  const sessionFile = path.join(root, "session.jsonl");
  fs.mkdirSync(worktree);
  fs.mkdirSync(runtime);
  fs.writeFileSync(sessionFile, "");
  const hash = crypto
    .createHash("sha256")
    .update(path.resolve(sessionFile))
    .digest("hex")
    .slice(0, 20);
  const socketPath = path.join(runtime, "pi-paseo", `${hash}.sock`);
  fs.mkdirSync(path.dirname(socketPath));
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  let connection: net.Socket | undefined;
  server.once("connection", (socket) => {
    connection = socket;
  });
  const child = spawn(process.execPath, [shim, "--mode", "rpc", "--session", sessionFile], {
    cwd: worktree,
    env: {
      ...process.env,
      HOME: root,
      XDG_RUNTIME_DIR: runtime,
      PASEO_AGENT_ID: "",
      PI_REAL_BIN: "/must-not-launch",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("shim did not connect to its mirror")),
        3000,
      );
      server.once("connection", () => {
        clearTimeout(timeout);
        resolve();
      });
    });
    connection!.destroy();
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const poll = () => {
        if (output.includes('"type":"process_exit"')) return resolve();
        if (child.exitCode !== null || Date.now() > deadline) {
          return reject(new Error(`shim did not enter tombstone: ${output}`));
        }
        setTimeout(poll, 10);
      };
      poll();
    });
    const deadline = Date.now() + 3000;
    while (fs.readlinkSync(`/proc/${child.pid}/cwd`) === worktree && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.notEqual(
      fs.readlinkSync(`/proc/${child.pid}/cwd`),
      worktree,
      "tombstone must release the completed worktree",
    );
    child.stdin.write('{"id":"tombstone-check","type":"prompt"}\n');
    const responseDeadline = Date.now() + 3000;
    while (!output.includes('"id":"tombstone-check"') && Date.now() < responseDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.match(output, /"id":"tombstone-check"/);
    assert.equal(child.exitCode, null, "read-only mirror remains alive after releasing cwd");
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

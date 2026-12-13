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

async function until(check: () => boolean, what: string, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// #74: a Pi that Paseo started must stop once a terminal Pi opens the same session.
test("the shim stops its own Pi when a terminal Pi opens the session (#74)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-takeover-"));
  const runtime = path.join(root, "runtime");
  const sessionFile = path.join(root, "session.jsonl");
  const marker = path.join(root, "stopped");
  fs.mkdirSync(runtime);
  fs.writeFileSync(sessionFile, "");
  const fakePi = path.join(root, "fake-pi.mjs");
  fs.writeFileSync(
    fakePi,
    `import fs from "node:fs";
process.on("SIGTERM", () => { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0); });
process.stdout.write(JSON.stringify({ type: "ready" }) + "\\n");
setInterval(() => {}, 1000);
`,
  );
  const child = spawn(process.execPath, [shim, "--mode", "rpc", "--session", sessionFile], {
    env: {
      ...process.env,
      HOME: root,
      XDG_RUNTIME_DIR: runtime,
      PASEO_AGENT_ID: "",
      PI_REAL_BIN: fakePi,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (errors += chunk));
  const server = net.createServer((socket) => socket.destroy());
  try {
    await until(() => output.includes('"type":"ready"'), `the fake Pi to start: ${errors}`);
    // No terminal Pi yet, so the shim's own Pi keeps running.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(child.exitCode, null);
    assert.equal(fs.existsSync(marker), false);

    const hash = crypto
      .createHash("sha256")
      .update(path.resolve(sessionFile))
      .digest("hex")
      .slice(0, 20);
    const socketPath = path.join(runtime, "pi-paseo", `${hash}.sock`);
    fs.mkdirSync(path.dirname(socketPath), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });

    await until(() => child.exitCode !== null, "the shim to exit");
    assert.equal(fs.existsSync(marker), true, "the shim's own Pi got SIGTERM");
    assert.match(output, /"type":"process_exit".*terminal Pi opened this session/);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

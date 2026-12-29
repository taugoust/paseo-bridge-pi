import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { terminals } from "../../plugin/server/terminal.js";
import { processStartToken } from "../../plugin/server/fork-runtime.js";

export async function privateTmux(run: (fixture: any) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-terminal-"));
  const socket = path.join(root, "tmux.sock");
  const previous = { HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  process.env.HOME = root;
  process.env.XDG_RUNTIME_DIR = root;
  try {
    const created = spawnSync(
      "tmux",
      ["-S", socket, "-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id}", "sleep 60"],
      { encoding: "utf8" },
    );
    if (created.status !== 0) throw new Error(created.stderr);
    const pane = await terminals.tmux.locatePane(socket, created.stdout.trim());
    const record = {
      agentId: "fork",
      forkCreated: true,
      sessionFile: path.join(root, "session.jsonl"),
      presentation: pane.presentation,
      pid: process.pid,
      processStartToken: processStartToken(),
      tuiKind: "unsafe",
    };
    await terminals.tmux.setPaneTags(socket, pane.paneId, {
      "@paseo_pi_agent_pid": String(process.pid),
      "@paseo_pi_agent_start_token": record.processStartToken,
    });
    await run({ root, socket, pane, record });
  } finally {
    spawnSync("tmux", ["-S", socket, "kill-server"], { stdio: "ignore" });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";

type ArchiveEvent = { agent: { id: string } };
type ArchiveServer = Pick<PluginServerContext, "addHook">;
type RuntimeRecord = {
  agentId?: string;
  forkCreated?: boolean;
  managed?: boolean;
  runtimeId?: string;
  sessionFile?: string;
  tmuxPane?: string;
  tmuxSocket?: string;
  tuiKind?: string;
  pid?: number;
};
type Run = typeof spawnSync;
type ArchiveOptions = {
  findRuntimeRecord?: (agentId: string) => RuntimeRecord | null;
  spawnSync?: Run;
};
type Cleanup = (agentId: string) => unknown;

function findForkRuntimeRecord(agentId: string): RuntimeRecord | null {
  const directory = path.join(os.homedir(), ".pi", "paseo-bridge", "runtimes");
  let files: string[];
  try {
    files = fs.readdirSync(directory);
  } catch {
    return null;
  }
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      if (
        record?.agentId === agentId &&
        record.forkCreated === true &&
        record.managed !== true &&
        !record.runtimeId &&
        typeof record.sessionFile === "string" &&
        typeof record.tmuxPane === "string"
      ) {
        return record;
      }
    } catch {
      // Ignore incomplete runtime records.
    }
  }
  return null;
}

export function reconcileForkArchive(agentId: string, options: ArchiveOptions = {}) {
  const record = (options.findRuntimeRecord ?? findForkRuntimeRecord)(agentId);
  if (!record) return "not-fork";
  if (
    record.agentId !== agentId ||
    record.forkCreated !== true ||
    record.managed === true ||
    record.runtimeId ||
    typeof record.sessionFile !== "string" ||
    typeof record.tmuxPane !== "string" ||
    (record.tuiKind !== "supervised" && record.tuiKind !== "unsafe")
  ) {
    return "stale";
  }

  const run = options.spawnSync ?? spawnSync;
  const socketArgs = record.tmuxSocket ? ["-S", record.tmuxSocket] : [];
  const pane = run(
    "tmux",
    [
      ...socketArgs,
      "display-message",
      "-p",
      "-t",
      record.tmuxPane,
      "#{session_name}\\t#{window_id}\\t#{pane_id}\\t#{@paseo_pi_agent_pid}",
    ],
    { encoding: "utf8", timeout: 5_000 },
  );
  const [sessionName, windowId, paneId, agentPid] = pane.stdout.trim().split("\t");
  if (
    pane.status !== 0 ||
    !sessionName ||
    !windowId ||
    paneId !== record.tmuxPane ||
    !Number.isSafeInteger(Number(agentPid)) ||
    Number(agentPid) !== record.pid
  ) {
    return "stale";
  }

  const killed = run("tmux", [...socketArgs, "kill-pane", "-t", paneId], {
    encoding: "utf8",
    timeout: 5_000,
  });
  return killed.status === 0 ? "killed" : "stale";
}

export function registerForkArchiveHook(
  server: ArchiveServer,
  cleanup: Cleanup = reconcileForkArchive,
) {
  return server.addHook("agent.archive.after", async ({ agent }) => {
    cleanup(agent.id);
  });
}

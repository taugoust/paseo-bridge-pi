import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { terminal } from "./terminal.js";

function readRuntimeRecords() {
  const directory = path.join(os.homedir(), ".pi", "paseo-bridge", "runtimes");
  let files;
  try {
    files = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const records = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      if (record && typeof record === "object") records.push(record);
    } catch {
      /* Ignore incomplete records. */
    }
  }
  return records;
}
function readRuntimeRecord(sourceSessionFile) {
  const expected = path.resolve(sourceSessionFile);
  return (
    readRuntimeRecords().find(
      (record) =>
        typeof record.sessionFile === "string" &&
        path.resolve(record.sessionFile) === expected &&
        typeof record.tmuxPane === "string",
    ) ?? null
  );
}
export function findForkRuntimeRecord(agentId) {
  return (
    readRuntimeRecords().find(
      (record) =>
        record.agentId === agentId &&
        record.forkCreated === true &&
        record.managed !== true &&
        !record.runtimeId &&
        typeof record.sessionFile === "string" &&
        typeof record.tmuxPane === "string",
    ) ?? null
  );
}
export async function findSourcePane(sourceSessionFile, options = {}) {
  const backend = options.terminal ?? terminal;
  const record =
    options.runtimeRecord ?? (options.readRuntimeRecord ?? readRuntimeRecord)(sourceSessionFile);
  if (record?.backend === "hc" || !record?.tmuxPane)
    throw new Error("the source Pi session has no live tmux runtime record");
  if (record.tuiKind !== "supervised" && record.tuiKind !== "unsafe")
    throw new Error(
      "the source Pi runtime record has no valid TUI trust mode. Reload the source session",
    );
  const pane = await backend.inspectPaneDetails(record.tmuxSocket, record.tmuxPane, [
    "@paseo_pi_agent_pid",
    "@paseo_pi_agent_start_token",
    "@paseo_agent_id",
  ]);
  if (
    !pane ||
    pane.paneId !== record.tmuxPane ||
    !pane.containerPath[0] ||
    !pane.containerPath[1] ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0 ||
    Number(pane.tags["@paseo_pi_agent_pid"]) !== record.pid
  )
    throw new Error("the source Pi tmux runtime record is stale");
  return {
    rootId: pane.containerPath[0],
    windowId: pane.containerPath[1],
    paneId: pane.paneId,
    agentPid: record.pid,
    socketPath: record.tmuxSocket || undefined,
    tuiKind: record.tuiKind,
    tags: pane.tags,
  };
}
export async function killTmuxPane(paneId, options = {}) {
  return (options.terminal ?? terminal).closePane(options.socketPath, paneId, options.expected);
}
export async function killForkPaneForAgent(agentId, options = {}) {
  const record =
    options.runtimeRecord ?? (options.findRuntimeRecord ?? findForkRuntimeRecord)(agentId);
  if (
    !record ||
    record.agentId !== agentId ||
    record.forkCreated !== true ||
    record.managed === true ||
    record.backend === "hc" ||
    record.runtimeId
  )
    return false;
  let pane;
  try {
    pane = await findSourcePane(record.sessionFile, { ...options, runtimeRecord: record });
  } catch {
    return false;
  }
  if (pane.paneId !== record.tmuxPane) return false;
  return killTmuxPane(pane.paneId, {
    ...options,
    socketPath: pane.socketPath,
    expected: { tags: pane.tags },
  });
}

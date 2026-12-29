import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { terminal } from "./terminal.js";
import { parseTmuxTarget, validateTmuxTarget } from "./tmux-target.js";
import { assertNoLiveRuntimeOwner } from "./runtime-registry.js";

const DEFAULT_FORK_START_TIMEOUT_MS = 120_000;
const MAX_FORK_START_TIMEOUT_MS = 600_000;

export function forkStartupTimeoutMs(value = process.env.PI_PASEO_FORK_START_TIMEOUT_MS) {
  if (value == null || String(value).trim() === "") return DEFAULT_FORK_START_TIMEOUT_MS;
  const milliseconds = Number(value);
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < 1_000 ||
    milliseconds > MAX_FORK_START_TIMEOUT_MS
  ) {
    throw new Error("PI_PASEO_FORK_START_TIMEOUT_MS must be an integer between 1000 and 600000");
  }
  return milliseconds;
}

export function pipePathForAgent(agentId) {
  const dir = process.env.XDG_RUNTIME_DIR
    ? path.join(process.env.XDG_RUNTIME_DIR, "pi-paseo")
    : path.join(os.homedir(), ".pi", "paseo-bridge");
  return path.join(dir, `agent-${agentId}.sock`);
}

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
      // Ignore incomplete records.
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
  if (record.tuiKind !== "supervised" && record.tuiKind !== "unsafe") {
    throw new Error(
      "the source Pi runtime record has no valid TUI trust mode. Reload the source session",
    );
  }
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
  ) {
    throw new Error("the source Pi tmux runtime record is stale");
  }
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

export function selectForkTuiBin(sourcePane, launchers) {
  const tuiBin = sourcePane.tuiKind === "supervised" ? launchers.supervised : launchers.unsafe;
  if (!tuiBin) throw new Error(`no ${sourcePane.tuiKind} Pi TUI launcher is configured for forks`);
  return tuiBin;
}

export function isPaseoGeneratedIntegrationExtension(extensionPath) {
  return /(?:^|[\\/])paseo-pi-extension-[^\\/]+[\\/]paseo-integration\.mjs$/.test(
    String(extensionPath),
  );
}

export function buildTuiArgs(rpcArgs, sessionFile) {
  const result = [];
  for (let index = 0; index < rpcArgs.length; index += 1) {
    const arg = rpcArgs[index];
    if (arg === "--mode" || arg === "--session") {
      index += 1;
      continue;
    }
    if (arg === "--extension") {
      const extensionPath = rpcArgs[index + 1];
      if (extensionPath !== undefined) index += 1;
      if (isPaseoGeneratedIntegrationExtension(extensionPath)) continue;
      result.push(arg);
      if (extensionPath !== undefined) result.push(extensionPath);
      continue;
    }
    if (
      arg.startsWith("--extension=") &&
      isPaseoGeneratedIntegrationExtension(arg.slice("--extension=".length))
    ) {
      continue;
    }
    if (arg.startsWith("--mode=") || arg.startsWith("--session=") || arg === "--no-session")
      continue;
    result.push(arg);
  }
  result.push("--session", sessionFile);
  return result;
}

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

export function buildTuiShellCommand(input) {
  const env = {
    PI_PASEO_EXISTING_AGENT_ID: input.agentId,
    PI_PASEO_AGENT_SOCKET: input.socketPath,
    PI_PASEO_BRIDGE_NO_IMPORT: "1",
    PI_PASEO_FORK_CREATED: input.forkCreated === false ? "0" : "1",
    ...(input.target ? { PI_PASEO_TMUX_TARGET: JSON.stringify(input.target) } : {}),
  };
  const words = ["env"];
  for (const [name, value] of Object.entries(env)) words.push(`${name}=${shellQuote(value)}`);
  words.push(shellQuote(input.tuiBin), ...input.tuiArgs.map(shellQuote));
  return words.join(" ");
}

export async function launchForkTui(input, options = {}) {
  const backend = options.terminal ?? terminal;
  const sourcePane = input.sourcePane ?? (await findSourcePane(input.sourceSessionFile, options));
  const target = input.target ?? parseTmuxTarget();
  if (target) await validateTmuxTarget(target, options);
  const socketPath = input.socketPath ?? pipePathForAgent(input.agentId);
  assertNoLiveRuntimeOwner(input.forkSessionFile, { agentId: input.agentId });
  try {
    fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    fs.unlinkSync(socketPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const command = buildTuiShellCommand({
    agentId: input.agentId,
    socketPath,
    tuiBin: input.tuiBin,
    tuiArgs: buildTuiArgs(input.rpcArgs, input.forkSessionFile),
    forkCreated: input.forkCreated,
    target,
  });
  const tmuxSocket = target?.tmuxSocket ?? sourcePane.socketPath;
  const launch = { cwd: input.cwd, command, observeProcess: false };
  const { paneId } =
    target || input.placement === "pane"
      ? await backend.createPane(
          tmuxSocket,
          target ? `${target.tmuxSessionId}:${target.tmuxWindowId}` : sourcePane.windowId,
          { ...launch, detached: true },
        )
      : await backend.createContainer(tmuxSocket, sourcePane.rootId, launch);
  if (!/^%\d+$/.test(paneId)) throw new Error("tmux did not return the forked Pi pane id");
  if (process.platform === "linux") {
    // Layout is presentation, not launch authority: keep the owned TUI if a
    // concurrent resize/removal makes this best-effort operation fail.
    try {
      await backend.setLayout(tmuxSocket, paneId, "tiled");
    } catch {}
  }
  return { paneId, socketPath, sourcePane, tmuxSocket };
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

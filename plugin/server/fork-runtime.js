import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { presentationTerminalId } from "@taugoust/pi-terminal/presentation";
import { terminals } from "./terminal.js";

const OWNER_TAGS = ["@paseo_pi_agent_pid", "@paseo_pi_agent_start_token", "@paseo_agent_id"];
const OWNER_EXIT_DEADLINE_MS = 10_000;

export function processStartToken(pid = process.pid) {
  if (process.platform !== "linux") return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/);
    const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return `${boot}:${fields[19]}`;
  } catch {
    return null;
  }
}

export function runtimeOwnerMayBeAlive(record, options = {}) {
  if (!Number.isSafeInteger(record.pid) || record.pid < 1) return true;
  const kill = options.kill ?? process.kill;
  try {
    kill(record.pid, 0);
  } catch (error) {
    return error.code !== "ESRCH";
  }
  const startToken = (options.processStartToken ?? processStartToken)(record.pid);
  // Old records and platforms without start tokens remain conservative.
  return !record.processStartToken || !startToken || record.processStartToken === startToken;
}

/** A zombie has exited. Its parent may not have reaped it yet. */
function ownerExited(record) {
  let stat;
  try {
    stat = fs.readFileSync(`/proc/${record.pid}/stat`, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return ["Z", "X"].includes(fields[0]) || !record.processStartToken.endsWith(`:${fields[19]}`);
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
        terminals[record.presentation?.backend],
    ) ?? null
  );
}
/** Forks and projected roots. Harness-managed runtimes keep their own reap authority. */
function archivable(record, agentId) {
  return (
    record?.agentId === agentId &&
    (record.forkCreated === true || Boolean(record.workspaceId)) &&
    record.managed !== true &&
    !record.runtimeId &&
    record.lifecycle !== "reaped" &&
    typeof record.sessionFile === "string" &&
    Boolean(terminals[record.presentation?.backend])
  );
}
export function findArchiveRuntimeRecord(agentId) {
  return readRuntimeRecords().find((record) => archivable(record, agentId)) ?? null;
}
export async function findSourcePane(sourceSessionFile, options = {}) {
  const record =
    options.runtimeRecord ?? (options.readRuntimeRecord ?? readRuntimeRecord)(sourceSessionFile);
  const ref = record?.presentation;
  const backend = terminals[ref?.backend];
  if (!backend) throw new Error("the source Pi session has no live terminal runtime record");
  if (record.tuiKind !== "supervised" && record.tuiKind !== "unsafe")
    throw new Error(
      "the source Pi runtime record has no valid TUI trust mode. Reload the source session",
    );
  const pane = await backend.locatePane(ref.socketPath, ref.paneId, { tags: OWNER_TAGS });
  // Atomic backends carry the owner's own pane tags. Others rely on the private
  // registry owner identity at the exact observed placement.
  const owned =
    backend.capabilities.guardedMutations === "atomic"
      ? pane?.tags["@paseo_pi_agent_pid"] === String(record.pid) &&
        pane.tags["@paseo_pi_agent_start_token"] === record.processStartToken
      : processStartToken(record.pid) === record.processStartToken;
  if (JSON.stringify(pane?.presentation) !== JSON.stringify(ref) || !owned)
    throw new Error("the source Pi terminal runtime record is stale");
  return {
    backend,
    server: pane.presentation.socketPath,
    serverId: pane.serverId,
    rootId: pane.sessionId,
    containerId: pane.containerId,
    paneId: pane.paneId,
    presentation: pane.presentation,
    agentPid: record.pid,
    tuiKind: record.tuiKind,
    tags: pane.tags,
  };
}
/** The exact owner an exit request is meant for. Pi compares it with its own identity. */
export function exitRequest({ agentId, pid, processStartToken, presentation }) {
  return `${JSON.stringify({ agentId, pid, processStartToken, presentation })}\n`;
}
/** Resolves once the owner accepted and its process closed the connection. */
function requestOwnerExit(record) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(`${record.bridgeSocket}.archive`);
    const deadline = setTimeout(() => {
      socket.destroy();
      reject(new Error("The Pi did not exit"));
    }, OWNER_EXIT_DEADLINE_MS);
    let reply = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(exitRequest(record)));
    socket.on("data", (chunk) => (reply += chunk));
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(deadline);
      if (reply.startsWith('{"success":true}')) resolve();
      else reject(new Error("The Pi refused to exit"));
    });
  });
}
/** Ends the owner `findSourcePane` verified through Pi's normal shutdown, then closes the pane it leaves. */
export async function endRuntime(record, pane) {
  const deadline = Date.now() + OWNER_EXIT_DEADLINE_MS;
  await requestOwnerExit(record);
  // The kernel closes an exiting owner's descriptors just before it publishes the exit.
  while (!ownerExited(record)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  let remaining;
  try {
    remaining = await pane.backend.locatePane(pane.server, pane.paneId);
  } catch (error) {
    if (pane.backend.isMissingServerError(error, pane.server)) return true;
    throw error;
  }
  // The owner leaves its tags for the atomic close. Other backends close the same stable terminal.
  if (
    remaining &&
    presentationTerminalId(remaining.presentation) === presentationTerminalId(pane.presentation)
  )
    await pane.backend.closePane(
      pane.server,
      remaining.paneId,
      pane.backend.capabilities.guardedMutations === "atomic" ? { tags: pane.tags } : undefined,
    );
  return true;
}
export async function closeArchivedRuntime(agentId, options = {}) {
  const record = options.runtimeRecord ?? findArchiveRuntimeRecord(agentId);
  return (
    archivable(record, agentId) &&
    endRuntime(record, await findSourcePane(record.sessionFile, { runtimeRecord: record }))
  );
}

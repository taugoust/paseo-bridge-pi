import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { terminals } from "../plugin/server/terminal.js";
import { processStartToken, runtimeOwnerMayBeAlive } from "../plugin/server/fork-runtime.js";
export { processStartToken, runtimeOwnerMayBeAlive } from "../plugin/server/fork-runtime.js";
import crypto from "node:crypto";

/** Allocation claim survives an uncertain launcher crash. A published bridge
 * releases it; a stale claim requires explicit operator/harness reconciliation. */
export function claimRuntimeLaunch(
  agentId,
  directory = path.join(os.homedir(), ".pi", "paseo-bridge", "launches"),
) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(
    directory,
    `${crypto.createHash("sha256").update(agentId).digest("hex")}.json`,
  );
  const nonce = crypto.randomUUID();
  let fd;
  try {
    fd = fs.openSync(file, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(
        `Pi runtime launch is already pending or unresolved: ${file}. Refusing another allocation.`,
      );
    throw error;
  }
  try {
    fs.writeFileSync(
      fd,
      JSON.stringify({ agentId, pid: process.pid, processStartToken: processStartToken(), nonce }),
    );
  } finally {
    fs.closeSync(fd);
  }
  return () => {
    try {
      if (JSON.parse(fs.readFileSync(file, "utf8")).nonce === nonce) fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  };
}

export const REAPED_RUNTIME_ERROR =
  "This managed Pi runtime was explicitly reaped. Reconnecting cannot restart it. Launch a new child or explicitly continue as a new runtime.";

export function validRuntimeReapingEvent(event, env = process.env) {
  return Boolean(
    event &&
    typeof event === "object" &&
    !Array.isArray(event) &&
    Object.keys(event).sort().join(",") === "attempt,childId,runtimeId,taskId,workerEpoch" &&
    env.PI_HARNESS_RUNTIME_ID?.trim() &&
    env.PI_HARNESS_CHILD_ID?.trim() &&
    event.runtimeId === env.PI_HARNESS_RUNTIME_ID.trim() &&
    event.childId === env.PI_HARNESS_CHILD_ID.trim() &&
    typeof event.taskId === "string" &&
    event.taskId === env.PI_HARNESS_TASK_ID?.trim() &&
    Number.isSafeInteger(event.attempt) &&
    String(event.attempt) === env.PI_HARNESS_ATTEMPT?.trim() &&
    typeof event.workerEpoch === "string" &&
    /^[a-f0-9]{32}$/.test(event.workerEpoch),
  );
}

export function assertRuntimeNotReaped(records) {
  if (records.some((record) => record.lifecycle === "reaped"))
    throw new Error(REAPED_RUNTIME_ERROR);
}

export function harnessRuntimeMetadata(env = process.env) {
  const value = (key) => env[key]?.trim() || null;
  const runtimeId = value("PI_HARNESS_RUNTIME_ID");
  return {
    managed: Boolean(runtimeId),
    runtimeId,
    parentSessionId: value("PI_HARNESS_PARENT_SESSION_ID"),
    taskId: value("PI_HARNESS_TASK_ID"),
    groupId: value("PI_HARNESS_GROUP_ID"),
    childId: value("PI_HARNESS_CHILD_ID"),
    attempt: value("PI_HARNESS_ATTEMPT"),
    controlSocket: value("PI_HARNESS_CONTROL_SOCKET"),
    ...(value("PI_HARNESS_WORKER_EPOCH") ? { workerEpoch: value("PI_HARNESS_WORKER_EPOCH") } : {}),
  };
}

function ownerBackend(presentation, agentId, identity) {
  const backend = terminals[presentation?.backend];
  return backend?.capabilities.guardedMutations === "atomic" &&
    (agentId == null || /^[a-zA-Z0-9_-]+$/.test(agentId)) &&
    Number.isSafeInteger(identity.pid) &&
    identity.pid > 0 &&
    typeof identity.startToken === "string" &&
    /^[a-f0-9-]+:\d+$/.test(identity.startToken)
    ? backend
    : undefined;
}

function paneOwnerTags(agentId, identity) {
  return {
    "@paseo_agent_id": agentId,
    "@paseo_pi_agent_pid": String(identity.pid),
    "@paseo_pi_agent_start_token": identity.startToken,
  };
}

export async function markPaseoAgentPane(
  presentation,
  agentId,
  identity = { pid: process.pid, startToken: processStartToken() },
) {
  const backend = ownerBackend(presentation, agentId, identity);
  if (!backend) return false;
  try {
    return await backend.setPaneTags(
      presentation.socketPath,
      presentation.paneId,
      paneOwnerTags(agentId, identity),
    );
  } catch {
    return false;
  }
}

export async function clearPaseoAgentPane(
  presentation,
  agentId,
  identity = { pid: process.pid, startToken: processStartToken() },
) {
  const backend = ownerBackend(presentation, agentId, identity);
  if (!backend) return false;
  try {
    return await backend.setPaneTags(
      presentation.socketPath,
      presentation.paneId,
      { "@paseo_agent_id": null, "@paseo_pi_agent_pid": null, "@paseo_pi_agent_start_token": null },
      { tags: paneOwnerTags(agentId ?? "", identity) },
    );
  } catch {
    return false;
  }
}

/** Normal exit is not reap. Retain managed launch identity for its exact parent's cleanup. */
export function retireRuntimeRecord(file) {
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      record?.pid === process.pid &&
      record.lifecycle !== "reaped" &&
      record.managed !== true &&
      !record.runtimeId
    )
      fs.unlinkSync(file);
  } catch {
    // Absent, stale, or replaced by a newer owner.
  }
}

export function runtimeRegistryDirectory() {
  return path.join(os.homedir(), ".pi", "paseo-bridge", "runtimes");
}

export function readRuntimeRecords(directory = runtimeRegistryDirectory()) {
  let files;
  try {
    files = fs.readdirSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return files
    .filter((file) => file.endsWith(".json"))
    .map((file) => {
      // Records are atomically published. Corruption is not evidence that an
      // owner has exited: fail closed rather than starting another writer.
      const record = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid Pi runtime registry record");
      }
      return record;
    });
}

export function matchingRuntimeRecords(sessionFile, agentId, records = readRuntimeRecords()) {
  const normalize = (value) => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return records.filter(
    (record) =>
      (agentId && record.agentId === agentId) ||
      (sessionFile &&
        typeof record.sessionFile === "string" &&
        normalize(record.sessionFile) === normalize(sessionFile)),
  );
}

export function assertNoLiveRuntimeOwner(sessionFile, options = {}) {
  const records = matchingRuntimeRecords(sessionFile, options.agentId, options.records);
  assertRuntimeNotReaped(records);
  const owner = records.find(
    (record) =>
      record.pid !== options.ignorePid &&
      (record.managed === true || record.runtimeId || runtimeOwnerMayBeAlive(record, options)),
  );
  if (owner)
    throw new Error(
      `Pi session already has a live or unresolved managed runtime owner (PID ${owner.pid}). Bridge unavailable. Refusing to launch a second Pi. Reconnect or explicitly reap the existing runtime first.`,
    );
}

import { homedir } from "node:os";
import { join } from "node:path";
import {
  MANAGED_ARCHIVE_TIMEOUT_MS,
  managedArchiveSocketPath,
  validateManagedArchiveRequest,
} from "../shared/managed-archive.ts";
import { readPrivateChildRuntimes, processStartToken } from "./child-runtime-registry.ts";
import {
  readAccountControlsDescriptor,
  validateAccountControlsDescriptor,
} from "./account-controls-transport.ts";
import { callBtwOnce } from "./btw-transport.ts";

/** Resolve only the exact live direct parent. Native reap retains all lifetime authority. */
export async function archiveManagedRuntime(agentId: string) {
  let records: any[];
  try {
    records = await readPrivateChildRuntimes();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const children = records.filter((record) => record.agentId === agentId);
  if (!children.some((record) => record.managed === true || record.runtimeId)) return;
  const child = children[0];
  const parents = records.filter((record) => record.sessionId === child.parentSessionId);
  const parent = parents[0];
  if (
    children.length !== 1 ||
    parents.length !== 1 ||
    child.managed !== true ||
    !["active", "reaped"].includes(child.lifecycle) ||
    parent.lifecycle !== "active" ||
    typeof parent.agentId !== "string" ||
    !Number.isSafeInteger(parent.pid) ||
    parent.pid < 1 ||
    typeof parent.processStartToken !== "string" ||
    parent.processStartToken !== processStartToken(parent.pid)
  )
    throw new Error("Managed archive owner is stale or ambiguous");
  const descriptor = await readAccountControlsDescriptor(
    parent.agentId,
    join(homedir(), ".pi", "paseo-bridge", "managed-archive"),
  );
  if (
    !validateAccountControlsDescriptor(descriptor, parent.agentId) ||
    descriptor.sessionId !== child.parentSessionId ||
    descriptor.socketPath !== managedArchiveSocketPath(parent.bridgeSocket)
  )
    throw new Error("Reload the parent Pi to enable managed archive");
  const request = {
    sessionId: descriptor.sessionId,
    serviceEpoch: descriptor.serviceEpoch,
    taskId: child.taskId,
    childId: child.childId,
    attempt: Number(child.attempt),
    runtimeId: child.runtimeId,
    workerEpoch: child.workerEpoch,
  };
  if (!validateManagedArchiveRequest(request))
    throw new Error("Managed archive identity is incomplete");
  const result = await callBtwOnce(
    descriptor,
    { operation: "archive", ...request },
    MANAGED_ARCHIVE_TIMEOUT_MS,
    "managed_archive",
  );
  if ((result as any)?.archived !== true) throw new Error("Managed archive was not confirmed");
}

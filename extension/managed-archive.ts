import { join } from "node:path";
import {
  writeAccountControlsDescriptor,
  removeAccountControlsDescriptor,
} from "./account-controls-operator.js";

import { validateManagedArchiveRequest } from "../plugin/shared/managed-archive.ts";
export {
  MANAGED_ARCHIVE_TIMEOUT_MS,
  managedArchiveSocketPath,
} from "../plugin/shared/managed-archive.ts";

export const managedArchiveDirectory = (base: string) => join(base, "managed-archive");
export const writeManagedArchiveDescriptor = (base: string, descriptor: any) =>
  writeAccountControlsDescriptor(managedArchiveDirectory(base), descriptor);
export const removeManagedArchiveDescriptor = (base: string, agentId: string, epoch: string) =>
  removeAccountControlsDescriptor(managedArchiveDirectory(base), agentId, epoch);

/** A separate parent-owned mutation service, never a read-only harness method. */
export function managedArchiveService(sessionId: string | undefined) {
  const service = (globalThis as any).__paeManagedArchiveV1;
  return sessionId &&
    service?.protocol === 1 &&
    service.sessionId === sessionId &&
    typeof service.serviceEpoch === "string" &&
    typeof service.archive === "function"
    ? service
    : undefined;
}

export async function runManagedArchive(request: any, sessionId: string | undefined) {
  const service = managedArchiveService(sessionId);
  const { operation, ...input } = request ?? {};
  if (
    operation !== "archive" ||
    !validateManagedArchiveRequest(input) ||
    !service ||
    input.sessionId !== service.sessionId ||
    input.serviceEpoch !== service.serviceEpoch
  )
    throw new Error("Managed archive identity changed");
  const result = await service.archive(input);
  if (managedArchiveService(sessionId) !== service || result?.archived !== true)
    throw new Error("Managed archive was not confirmed by the current parent");
  return result;
}

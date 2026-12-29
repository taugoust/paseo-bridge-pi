export const MANAGED_ARCHIVE_TIMEOUT_MS = 120_000;
export const managedArchiveSocketPath = (pipe: string) => `${pipe}.managed-archive`;

export type ManagedArchiveRequest = {
  sessionId: string;
  serviceEpoch: string;
  taskId: string;
  childId: string;
  attempt: number;
  runtimeId: string;
  workerEpoch: string;
};

export function validateManagedArchiveRequest(value: any): value is ManagedArchiveRequest {
  return Boolean(
    value &&
    Object.keys(value).sort().join(",") ===
      "attempt,childId,runtimeId,serviceEpoch,sessionId,taskId,workerEpoch" &&
    typeof value.sessionId === "string" &&
    value.sessionId.length > 0 &&
    value.sessionId.length <= 256 &&
    typeof value.serviceEpoch === "string" &&
    value.serviceEpoch.length > 0 &&
    value.serviceEpoch.length <= 256 &&
    /^subagent-task-[a-f0-9]{24}$/.test(value.taskId) &&
    /^subagent-child-[a-f0-9]{24}$/.test(value.childId) &&
    Number.isSafeInteger(value.attempt) &&
    value.attempt > 0 &&
    typeof value.runtimeId === "string" &&
    value.runtimeId.length > 0 &&
    value.runtimeId.length <= 256 &&
    typeof value.workerEpoch === "string" &&
    /^[a-f0-9]{32}$/.test(value.workerEpoch),
  );
}

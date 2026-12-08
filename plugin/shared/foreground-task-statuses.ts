// The protocol enum consumed by foreground-tasks.ts. Adding a wire status here
// changes ForegroundTask["status"] and therefore requires a presentation entry.
export const foregroundTaskStatuses = [
  "pending",
  "running",
  "waiting",
  "waiting-input",
  "waiting-permission",
  "completed",
  "failed",
  "cancelled",
  "lost",
  "reaped",
] as const;

// Read-only Jobs/Agents producers also report these statuses; they are not part
// of the foreground-task wire schema.
export const foregroundTaskPresentationExtensions = [
  "starting",
  "launching",
  "error",
  "unknown",
] as const;

export type ForegroundTaskStatus =
  (typeof foregroundTaskStatuses)[number] | (typeof foregroundTaskPresentationExtensions)[number];

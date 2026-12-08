import type { ForegroundTaskStatus } from "../shared/foreground-tasks";

export type StatusTone = "active" | "danger" | "muted" | "success";
export type StatusPresentation = { tone: StatusTone; label: string };

const STATUS_PRESENTATION: Record<ForegroundTaskStatus, StatusPresentation> = {
  pending: { tone: "active", label: "Pending" },
  starting: { tone: "active", label: "Starting" },
  launching: { tone: "active", label: "Launching" },
  running: { tone: "active", label: "Running" },
  waiting: { tone: "success", label: "Waiting" },
  "waiting-input": { tone: "success", label: "Waiting input" },
  "waiting-permission": { tone: "success", label: "Waiting permission" },
  completed: { tone: "success", label: "Completed" },
  failed: { tone: "danger", label: "Failed" },
  cancelled: { tone: "danger", label: "Cancelled" },
  lost: { tone: "danger", label: "Lost" },
  reaped: { tone: "muted", label: "Reaped" },
  error: { tone: "danger", label: "Failed" },
  unknown: { tone: "muted", label: "Unknown" },
};

export const statusPresentationStatuses = Object.keys(
  STATUS_PRESENTATION,
) as ForegroundTaskStatus[];

/** Unknown wire values fail closed instead of inheriting the healthy/idle color. */
export function statusPresentation(status: string): StatusPresentation {
  return Object.hasOwn(STATUS_PRESENTATION, status)
    ? STATUS_PRESENTATION[status as ForegroundTaskStatus]
    : STATUS_PRESENTATION.unknown;
}

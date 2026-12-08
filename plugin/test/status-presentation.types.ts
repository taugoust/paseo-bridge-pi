import { STATUS_PRESENTATION, type StatusPresentation } from "../client/status-presentation.ts";
import type { ForegroundTaskStatus } from "../shared/foreground-task-statuses.ts";

// A one-entry mutation of the production mapping must fail the configured check.
const { cancelled: _cancelled, ...missingCancelled } = STATUS_PRESENTATION;
// @ts-expect-error Removing cancelled cannot satisfy the total Record.
const incomplete: Record<ForegroundTaskStatus, StatusPresentation> = missingCancelled;
void incomplete;

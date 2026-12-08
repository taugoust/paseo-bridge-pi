import type { ForegroundTaskStatus } from "../shared/foreground-tasks.ts";
import type { StatusPresentation } from "../client/status-presentation.ts";

// This must stay an error: every shared status needs a tone and label.
// @ts-expect-error Deliberately incomplete mapping used to prove the Record is exhaustive.
const missingEveryEntry: Record<ForegroundTaskStatus, StatusPresentation> = {};
void missingEveryEntry;

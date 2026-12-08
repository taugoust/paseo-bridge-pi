import assert from "node:assert/strict";
import test from "node:test";
import type { ForegroundTaskStatus } from "../shared/foreground-tasks.ts";
import {
  statusPresentation,
  statusPresentationStatuses,
  type StatusPresentation,
} from "../client/status-presentation.ts";

// @ts-expect-error Every shared status must have a presentation entry.
const incomplete: Record<ForegroundTaskStatus, StatusPresentation> = {};
void incomplete;

test("status presentation maps every shared status and makes failures dangerous", () => {
  for (const status of statusPresentationStatuses) {
    const presentation = statusPresentation(status);
    assert.ok(presentation.label, `missing label for ${status}`);
    assert.ok(presentation.tone, `missing tone for ${status}`);
  }
  for (const status of ["cancelled", "failed", "lost", "error"] as const)
    assert.equal(statusPresentation(status).tone, "danger", status);
  assert.deepEqual(statusPresentation("new-future-status"), {
    tone: "muted",
    label: "Unknown",
  });
});

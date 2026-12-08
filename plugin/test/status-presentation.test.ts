import assert from "node:assert/strict";
import test from "node:test";
import {
  foregroundTaskPresentationExtensions,
  foregroundTaskStatuses,
} from "../shared/foreground-task-statuses.ts";
import { statusPresentation } from "../client/status-presentation.ts";

test("status presentation maps every shared status and makes failures dangerous", () => {
  for (const status of [...foregroundTaskStatuses, ...foregroundTaskPresentationExtensions]) {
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

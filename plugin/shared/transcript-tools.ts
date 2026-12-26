/** Bridge data-flow helpers only. Native code owns tool classification and text.
 * These helpers never infer identity, arguments or success from displayed prose. */
export type TranscriptToolStatus =
  "running" | "completed" | "failed" | "unknown" | "canceled" | "cancelled";

import { basename } from "node:path";

/** Find the active Paseo agent for the Pi session that directly launched a harness worker. */
export function harnessParentAgentId(
  parentSessionId: string | undefined,
  records: Iterable<unknown>,
): string | null {
  const sessionId = parentSessionId?.trim();
  if (!sessionId) return null;
  for (const value of records) {
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    if (
      record.lifecycle === "active" &&
      typeof record.sessionFile === "string" &&
      basename(record.sessionFile).includes(sessionId) &&
      typeof record.agentId === "string"
    )
      return record.agentId;
  }
  return null;
}

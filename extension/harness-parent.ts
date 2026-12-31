import { closeSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";

/** The Pi session id from a session file's header line, or null. */
export function sessionHeaderId(sessionFile: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(sessionFile, "r");
    const buffer = Buffer.alloc(4096);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, length).toString("utf8").split("\n", 1)[0];
    const header = JSON.parse(line);
    return header?.type === "session" && typeof header.id === "string" ? header.id : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Find the active Paseo agent for the Pi session that directly launched a harness worker.
 * Session files created through Paseo are not named after the Pi session id, so match the
 * recorded id first, then the file name, then the session file's header.
 */
export function harnessParentAgentId(
  parentSessionId: string | undefined,
  records: Iterable<unknown>,
  readSessionId: (sessionFile: string) => string | null = sessionHeaderId,
): string | null {
  const sessionId = parentSessionId?.trim();
  if (!sessionId) return null;
  const candidates: { sessionFile: string; agentId: string }[] = [];
  for (const value of records) {
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    if (
      record.lifecycle !== "active" ||
      typeof record.sessionFile !== "string" ||
      typeof record.agentId !== "string"
    )
      continue;
    if (record.sessionId === sessionId || basename(record.sessionFile).includes(sessionId))
      return record.agentId;
    if (record.sessionId === undefined || record.sessionId === null)
      candidates.push({ sessionFile: record.sessionFile, agentId: record.agentId });
  }
  for (const candidate of candidates)
    if (readSessionId(candidate.sessionFile) === sessionId) return candidate.agentId;
  return null;
}

export function harnessAgentUpdateArgs(
  agentId: string,
  parentAgentId: string | null,
  taskId: string | undefined,
  hostArgs: string[],
): string[] {
  const labels = [
    ...(parentAgentId && parentAgentId !== agentId
      ? [`paseo.parent-agent-id=${parentAgentId}`]
      : []),
    ...(taskId ? [`paseo.harness-task-id=${taskId}`] : []),
  ];
  return labels.length
    ? [
        "agent",
        "update",
        agentId,
        ...labels.flatMap((label) => ["--label", label]),
        "--json",
        ...hostArgs,
      ]
    : [];
}

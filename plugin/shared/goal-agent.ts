import {
  recordedAgentRoute,
  type WorktreeAgentEvidence,
  type WorktreeAgentSource,
} from "./worktree-agent.ts";

import { treeAttemptKey } from "./subagent-tree.ts";

/** Display evidence is independent of whether a current chat can be opened. */
export function goalAgentEvidence<T extends WorktreeAgentEvidence>(
  child: { taskId: string; childId: string; jobId: string; attempt: number },
  root: WorktreeAgentSource,
  items: readonly T[],
  complete: boolean,
): T | null {
  if (!complete) return null;
  const matches = items.filter(
    (item) =>
      item.taskId === child.taskId &&
      item.childId === child.childId &&
      item.groupId === child.jobId &&
      item.attempt === child.attempt &&
      (item.source ?? root).sessionId === root.sessionId,
  );
  return matches.length === 1 && !matches[0].stale ? matches[0] : null;
}

/** Only this coordinator's verified subtree determines its count. Owner-wide
 * partiality may belong to unrelated, exited agents and is not a count fence. */
export function goalWorkerCount(
  child: { taskId: string; childId: string; jobId: string; attempt: number },
  root: WorktreeAgentSource,
  inventory: {
    state: string;
    sessionId: string;
    stale?: boolean;
    rootPartial?: boolean;
    items: readonly (WorktreeAgentEvidence & { subtreePartial?: boolean; parentKey?: string })[];
  },
): number | undefined {
  if (
    inventory.state !== "available" ||
    inventory.stale ||
    inventory.sessionId !== root.sessionId ||
    inventory.rootPartial
  )
    return undefined;
  const coordinator = goalAgentEvidence(child, root, inventory.items, true);
  if (!coordinator || coordinator.subtreePartial !== false) return undefined;
  return new Set(
    inventory.items
      .filter((row) => row.parentKey === treeAttemptKey(coordinator))
      .map((row) => row.childId),
  ).size;
}

/** Dedicated assignment only. Neither shared cwd nor taskId alone proves membership. */
export function goalAgentRoute(
  child: { taskId: string; childId: string; jobId: string; attempt: number },
  root: WorktreeAgentSource,
  items: readonly WorktreeAgentEvidence[],
  complete: boolean,
) {
  const route = recordedAgentRoute(
    { ownerSessionId: root.sessionId, taskId: child.taskId, childId: child.childId },
    root,
    items,
    complete,
  );
  return route?.groupId === child.jobId && route.attempt === child.attempt ? route : null;
}

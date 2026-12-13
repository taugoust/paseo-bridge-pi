export type WorkSection = "jobs" | "agents" | "worktrees" | "goals";

function activityTimestamp(value: string | undefined): number | undefined {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function orderWorkSources<T extends { id: string; lastActivityAt?: string }>(
  sources: readonly T[],
): T[] {
  return [...sources].sort((left, right) => {
    const leftActivity = activityTimestamp(left.lastActivityAt);
    const rightActivity = activityTimestamp(right.lastActivityAt);
    if (leftActivity === undefined && rightActivity !== undefined) return 1;
    if (leftActivity !== undefined && rightActivity === undefined) return -1;
    return (rightActivity ?? 0) - (leftActivity ?? 0) || left.id.localeCompare(right.id);
  });
}

export function mostRecentWorkSource<T extends { id: string; lastActivityAt?: string }>(
  sources: readonly T[],
): T | undefined {
  return orderWorkSources(sources).find(
    (source) => activityTimestamp(source.lastActivityAt) !== undefined,
  );
}

/** One instance per host-scoped client contribution. Closing a native tab does
 * not dispose source-selection state, and this store has no work-control capabilities. */
export function createWorkTabState() {
  const selected = new Map<string, string>();
  const opened = new Map<string, number>();
  const versions = new Map<string, number>();
  const key = (workspaceId: string, agentId: string) => JSON.stringify([workspaceId, agentId]);
  // Claim once per contribution, even when a saved source proves invalid. A
  // later settings update must not silently select a different conversation.
  const claimed = new Set<string>();
  const explicit = new Map<string, number>();
  let revision = 0;
  const listeners = new Set<() => void>();
  return {
    selected(workspaceId: string) {
      return selected.get(workspaceId);
    },
    claimed(workspaceId: string) {
      return claimed.has(workspaceId);
    },
    claim(workspaceId: string) {
      claimed.add(workspaceId);
    },
    explicit(workspaceId: string) {
      return explicit.get(workspaceId);
    },
    select(workspaceId: string, agentId: string, restored = false) {
      claimed.add(workspaceId);
      if (!restored) explicit.set(workspaceId, ++revision);
      selected.set(workspaceId, agentId);
      listeners.forEach((listener) => listener());
    },
    opened(workspaceId: string, agentId: string) {
      return opened.get(key(workspaceId, agentId)) ?? 0;
    },
    version(workspaceId: string, agentId: string) {
      return versions.get(key(workspaceId, agentId)) ?? 0;
    },
    open(workspaceId: string, agentId: string) {
      const id = key(workspaceId, agentId);
      opened.set(id, (opened.get(id) ?? 0) + 1);
    },
    remove(workspaceId: string, agentId: string) {
      const id = key(workspaceId, agentId);
      versions.set(id, (versions.get(id) ?? 0) + 1);
      opened.delete(id);
      if (selected.get(workspaceId) !== agentId) return;
      selected.delete(workspaceId);
      // Keep the explicit-interaction marker: removing a subsequently
      // selected source must not revive an older in-flight restoration.
      listeners.forEach((listener) => listener());
    },
    refresh() {
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

import type { DelegatedGoal } from "./delegated-goals";
import type { WorkflowSnapshot } from "../shared/workflows";

export type GoalOwner = {
  id: string;
  agentId: string;
  workspaceId: string | null;
  title: string;
  archivedAt?: string | null;
};
export function goalOwnerCandidates(
  agents: readonly {
    id: string;
    provider?: string;
    title?: string | null;
    workspaceId?: string | null;
    archivedAt?: string | null;
  }[],
): GoalOwner[] {
  return agents
    .filter((agent) => agent.provider === "pi" && !!agent.workspaceId && !agent.archivedAt)
    .map((agent) => ({
      id: agent.id,
      agentId: agent.id,
      workspaceId: agent.workspaceId ?? null,
      title: agent.title || "Untitled conversation",
      archivedAt: agent.archivedAt,
    }));
}
export type GoalOwnerRow = {
  owner: GoalOwner;
  snapshot?: WorkflowSnapshot;
  loading: boolean;
  error?: string;
};
/** Merge presentation only. The per-owner workflow controller retains all authority. */
export function mergeHostGoals(rows: readonly GoalOwnerRow[]) {
  const candidates = rows.flatMap((row) =>
    (row.snapshot?.delegatedGoals?.entries ?? []).map((goal) => ({ goal, owner: row.owner })),
  );
  const seen = new Set<string>(),
    ambiguous = new Set<string>();
  for (const { goal } of candidates) {
    if (seen.has(goal.id)) ambiguous.add(goal.id);
    seen.add(goal.id);
  }
  const byGoal = new Map<string, GoalOwner>();
  const entries: DelegatedGoal[] = [];
  for (const { goal, owner } of candidates)
    if (!ambiguous.has(goal.id)) {
      entries.push(goal);
      byGoal.set(goal.id, owner);
    }
  const failures = rows.flatMap((row) => {
    const duplicate = row.snapshot?.delegatedGoals?.entries.some((goal) => ambiguous.has(goal.id));
    const error =
      row.error ??
      (duplicate
        ? "A Goal ID was reported by multiple owners; its actions are unavailable."
        : undefined);
    return error ? [{ owner: row.owner, error }] : [];
  });
  const loaded = new Set([...byGoal.values()].map((owner) => owner.id));
  return {
    entries,
    byGoal,
    failures,
    skipped: rows.reduce((sum, row) => sum + (row.snapshot?.delegatedGoals?.skipped ?? 0), 0),
    loading: rows.filter((row) => row.loading).map((row) => row.owner),
    loadedOwners: rows.filter((row) => loaded.has(row.owner.id)).map((row) => row.owner),
    owners: rows
      .filter(
        (row) =>
          loaded.has(row.owner.id) || failures.some((failure) => failure.owner.id === row.owner.id),
      )
      .map((row) => row.owner),
  };
}

/** The bridge skips saved Goals its view cannot show. Say so instead of hiding them silently. */
export function skippedGoalsNotice(skipped: number | undefined) {
  return skipped ? `${skipped} saved Goal${skipped === 1 ? "" : "s"} could not be shown.` : null;
}
export function routeHostGoal(
  fields: Record<string, unknown>,
  owners: ReadonlyMap<string, GoalOwner>,
  posts: ReadonlyMap<string, (fields: Record<string, unknown>) => Promise<unknown>>,
) {
  const owner =
    typeof fields.expectedGoalId === "string" ? owners.get(fields.expectedGoalId) : undefined;
  return owner ? (posts.get(owner.id)?.(fields) ?? Promise.resolve(false)) : Promise.resolve(false);
}

export function hostGoalOwnerFailure(knownGoals: boolean, failed: boolean) {
  return knownGoals && failed ? "Owner unavailable; any retained Goals are read-only." : undefined;
}

export function hostGoalRefetchInterval(
  data: { snapshot?: WorkflowSnapshot | null } | undefined,
  visible: boolean,
  knownGoals = false,
) {
  const entries = data?.snapshot?.delegatedGoals?.entries ?? [];
  if (!entries.length && !knownGoals) return 60_000;
  return visible && entries.some((goal) => goal.status === "active") ? 1_000 : 5_000;
}

/** Bound the host-wide discovery fanout without changing the existing RPC/query keys. */
export function limitOwnerReads(limit = 4) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function read<T>(run: () => Promise<T>): Promise<T> {
    if (active < limit) active++;
    else await new Promise<void>((resolve) => queue.push(resolve));
    try {
      return await run();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };
}

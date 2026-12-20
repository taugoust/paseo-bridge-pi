import { workflowStatusView, type WorkflowLastGood } from "./workflow-state.ts";
import type { WorkflowRequest, WorkflowSnapshot } from "../shared/workflows";
import type { WorktreeView } from "../shared/worktree-groups";

export type WorkflowSource = { hostId: string; agentId: string; workspaceId: string };
export type WorkflowStatusResult = {
  available: boolean;
  sessionId: string | null;
  runtimeEpoch: string | null;
  snapshot: WorkflowSnapshot | null;
};
type Memory = {
  binding?: string;
  lastGood?: WorkflowLastGood<{
    sessionId: string;
    runtimeEpoch: string;
    snapshot: WorkflowSnapshot;
  }>;
  latestStatus?: { sourceKey: string; result: WorkflowStatusResult };
  unavailable?: boolean;
  refreshUnavailable?: boolean;
  answers: Record<string, string>;
  pending: boolean;
  error?: string;
  sequence: number;
  worktreeView: WorktreeView;
  refreshed: number;
  failedAt: number;
};
// The existing Work workflow cache, shared by every observer of the same owner.
const memories = new Map<string, Memory>();
const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
export function workflowOwnerQuery(
  source: WorkflowSource,
  status: (target: { agentId: string; workspaceId: string }) => Promise<WorkflowStatusResult>,
) {
  const { hostId, agentId, workspaceId } = source;
  const sourceKey = JSON.stringify([hostId, agentId, workspaceId]);
  let saved = memories.get(sourceKey);
  if (!saved) {
    saved = {
      answers: {},
      pending: false,
      sequence: 0,
      worktreeView: "session",
      refreshed: 0,
      failedAt: 0,
    };
    memories.set(sourceKey, saved);
  }
  const memory = saved;
  return {
    source,
    sourceKey,
    saved: memory,
    options: {
      queryKey: ["pi-workflows", hostId, workspaceId, agentId],
      queryFn: async () => {
        const sequence = ++memory.sequence;
        try {
          const result = await status({ agentId, workspaceId });
          if (sequence !== memory.sequence) return result;
          memory.latestStatus = { sourceKey, result };
          if (result.available && result.snapshot && result.sessionId && result.runtimeEpoch) {
            const next = JSON.stringify([
              result.sessionId,
              result.runtimeEpoch,
              result.snapshot.serviceEpoch,
            ]);
            if (memory.binding && memory.binding !== next) {
              if (JSON.parse(memory.binding)[0] !== result.sessionId) {
                memory.answers = {};
                memory.worktreeView = "session";
              }
              if (!memory.pending && !result.snapshot.operationId) {
                memory.binding = next;
                memory.error = undefined;
              } else memory.lastGood = undefined;
            }
            memory.binding ??= next;
            if (memory.binding === next) {
              memory.lastGood = {
                sourceKey,
                binding: next,
                value: {
                  sessionId: result.sessionId,
                  runtimeEpoch: result.runtimeEpoch,
                  snapshot: result.snapshot,
                },
              };
              memory.refreshUnavailable = false;
              memory.unavailable = false;
              memory.refreshed = Math.max(memory.refreshed, sequence);
            } else memory.refreshUnavailable = true;
          } else if (!result.available) {
            memory.unavailable = true;
            memory.refreshUnavailable = !!memory.lastGood;
          } else {
            memory.unavailable = false;
            memory.refreshUnavailable = !!memory.lastGood;
          }
          return result;
        } catch (error) {
          if (sequence === memory.sequence) {
            memory.refreshUnavailable = true;
            memory.unavailable = !memory.lastGood;
          }
          throw error;
        }
      },
      refetchInterval: (q: { state: { data?: WorkflowStatusResult } }) =>
        q.state.data?.snapshot?.busy ||
        q.state.data?.snapshot?.goal?.status === "active" ||
        q.state.data?.snapshot?.delegatedGoals?.entries.some((entry) => entry.status === "active")
          ? 1000
          : 5000,
      refetchOnReconnect: true,
      staleTime: 0,
      notifyOnChangeProps: "all" as const,
    },
  };
}
export type WorkflowOwner = ReturnType<typeof workflowOwnerQuery>;
export function workflowOwnerView(owner: WorkflowOwner, query: { isError: boolean }) {
  const { saved, sourceKey } = owner;
  const lastGood = saved.lastGood;
  const lastGoodData = workflowStatusView({
    sourceKey,
    binding: saved.binding,
    lastGood,
    refreshFailed: query.isError || saved.refreshUnavailable === true,
    pending: saved.pending,
    actionFailed: saved.failedAt > 0 && saved.refreshed <= saved.failedAt,
  });
  const data = lastGoodData.value,
    snapshot = data?.snapshot;
  const binding = data ? lastGood?.binding : undefined;
  const latestStatus =
    saved.latestStatus?.sourceKey === sourceKey ? saved.latestStatus.result : undefined;
  const incomingBinding =
    latestStatus?.available &&
    latestStatus.snapshot &&
    latestStatus.sessionId &&
    latestStatus.runtimeEpoch
      ? JSON.stringify([
          latestStatus.sessionId,
          latestStatus.runtimeEpoch,
          latestStatus.snapshot.serviceEpoch,
        ])
      : undefined;
  return {
    lastGoodData,
    data,
    snapshot,
    binding,
    latestStatus,
    incomingBinding,
    current: !!binding && binding === saved.binding,
    locked: lastGoodData.locked || (saved.failedAt > 0 && saved.refreshed <= saved.failedAt),
  };
}
/** Both Work and the host view use this exact mutable owner/binding guard. */
export function workflowOwnerPost(
  owner: WorkflowOwner,
  view: ReturnType<typeof workflowOwnerView>,
  options: {
    isCurrent(): boolean;
    redraw(): void;
    refetch(): Promise<unknown>;
    control(input: {
      agentId: string;
      workspaceId: string;
      expectedRuntimeEpoch: string;
      request: WorkflowRequest;
    }): Promise<{ snapshot: WorkflowSnapshot; openedWorkspaceId: string | null }>;
    openWorkspace?(id: string): void;
  },
) {
  const { saved, sourceKey, source } = owner;
  const { binding, snapshot, data, locked } = view;
  const liveSourceBindingMatches = () => {
    const latest = saved.latestStatus;
    if (
      !options.isCurrent() ||
      latest?.sourceKey !== sourceKey ||
      latest.result.available !== true ||
      !latest.result.sessionId ||
      !latest.result.runtimeEpoch ||
      !latest.result.snapshot
    )
      return false;
    const latestBinding = JSON.stringify([
      latest.result.sessionId,
      latest.result.runtimeEpoch,
      latest.result.snapshot.serviceEpoch,
    ]);
    return !!saved.binding && saved.binding === latestBinding && saved.binding === binding;
  };
  return async (
    fields: Record<string, unknown>,
  ): Promise<false | { snapshot: WorkflowSnapshot }> => {
    if (
      !liveSourceBindingMatches() ||
      locked ||
      saved.pending ||
      saved.refreshUnavailable ||
      (saved.failedAt > 0 && saved.refreshed <= saved.failedAt) ||
      !snapshot ||
      !data?.runtimeEpoch ||
      !data.sessionId
    )
      return false;
    saved.pending = true;
    saved.error = undefined;
    options.redraw();
    try {
      const result = await options.control({
        agentId: source.agentId,
        workspaceId: source.workspaceId,
        expectedRuntimeEpoch: data.runtimeEpoch,
        request: {
          sessionId: data.sessionId,
          serviceEpoch: snapshot.serviceEpoch,
          requestId: uuid(),
          ...fields,
        } as WorkflowRequest,
      });
      await options.refetch();
      if (!liveSourceBindingMatches()) return false;
      if (result.openedWorkspaceId) options.openWorkspace?.(result.openedWorkspaceId);
      return result;
    } catch (error) {
      saved.failedAt = saved.sequence;
      saved.error =
        error instanceof Error && error.message
          ? error.message
          : "The action failed. Check the refreshed state before trying again.";
      void options.refetch();
      return false;
    } finally {
      saved.pending = false;
      options.redraw();
    }
  };
}

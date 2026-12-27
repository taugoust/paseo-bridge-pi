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
type Presentation = {
  lastGood?: WorkflowLastGood<{
    sessionId: string;
    runtimeEpoch: string;
    snapshot: WorkflowSnapshot;
  }>;
  latestStatus?: { sourceKey: string; result: WorkflowStatusResult };
  unavailable?: boolean;
  refreshUnavailable?: boolean;
  refreshed: number;
  sequence: number;
};
type Memory = {
  binding?: string;
  latestStatus?: Presentation["latestStatus"];
  presentations: [Presentation, Presentation];
  hasSavedGoals?: boolean;
  answers: Record<string, string>;
  pending: boolean;
  error?: string;
  sequence: number;
  worktreeView: WorktreeView;
  failedAt: number;
};
const memories = new Map<string, Memory>();
const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
export function workflowOwnerQuery(
  source: WorkflowSource,
  status: (target: {
    agentId: string;
    workspaceId: string;
    includeWorktrees: boolean;
  }) => Promise<WorkflowStatusResult>,
  includeWorktrees = false,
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
      presentations: [
        { sequence: 0, refreshed: 0 },
        { sequence: 0, refreshed: 0 },
      ],
      failedAt: 0,
    };
    memories.set(sourceKey, saved);
  }
  const memory = saved,
    presentation = memory.presentations[Number(includeWorktrees)];
  return {
    source,
    sourceKey,
    saved: memory,
    presentation,
    options: {
      queryKey: ["pi-workflows", hostId, workspaceId, agentId, includeWorktrees],
      queryFn: async () => {
        const sequence = ++memory.sequence;
        presentation.sequence = sequence;
        try {
          const result = await status({ agentId, workspaceId, includeWorktrees });
          if (sequence !== presentation.sequence) return result;
          presentation.latestStatus = { sourceKey, result };
          if (sequence === memory.sequence) memory.latestStatus = presentation.latestStatus;
          if (result.available && result.snapshot && result.sessionId && result.runtimeEpoch) {
            const next = JSON.stringify([
              result.sessionId,
              result.runtimeEpoch,
              result.snapshot.serviceEpoch,
            ]);
            if (sequence === memory.sequence && memory.binding && memory.binding !== next) {
              if (JSON.parse(memory.binding)[0] !== result.sessionId) {
                memory.hasSavedGoals = false;
                memory.answers = {};
                memory.worktreeView = "session";
              }
              if (!memory.pending && !result.snapshot.operationId) {
                memory.binding = next;
                memory.error = undefined;
              } else presentation.lastGood = undefined;
            }
            memory.binding ??= next;
            if (memory.binding === next) {
              if (result.snapshot.delegatedGoals?.entries.length) memory.hasSavedGoals = true;
              presentation.lastGood = {
                sourceKey,
                binding: next,
                value: {
                  sessionId: result.sessionId,
                  runtimeEpoch: result.runtimeEpoch,
                  snapshot: result.snapshot,
                },
              };
              presentation.refreshUnavailable = false;
              presentation.unavailable = false;
              presentation.refreshed = sequence;
            } else presentation.refreshUnavailable = true;
          } else {
            presentation.unavailable = !result.available;
            presentation.refreshUnavailable = !!presentation.lastGood;
          }
          return result;
        } catch (error) {
          if (sequence === presentation.sequence) {
            presentation.refreshUnavailable = true;
            presentation.unavailable = !presentation.lastGood;
          }
          if (sequence === memory.sequence) memory.latestStatus = undefined;
          throw error;
        }
      },
      refetchOnReconnect: true,
      staleTime: 0,
      notifyOnChangeProps: "all" as const,
    },
  };
}
export type WorkflowOwner = ReturnType<typeof workflowOwnerQuery>;
export function workflowOwnerView(owner: WorkflowOwner, query: { isError: boolean }) {
  const { saved, presentation, sourceKey } = owner;
  const lastGood = presentation.lastGood;
  const lastGoodData = workflowStatusView({
    sourceKey,
    binding: saved.binding,
    lastGood,
    refreshFailed: query.isError || presentation.refreshUnavailable === true,
    pending: saved.pending,
    actionFailed: saved.failedAt > 0 && presentation.refreshed <= saved.failedAt,
  });
  const data = lastGoodData.value,
    snapshot = data?.snapshot;
  const binding = data ? lastGood?.binding : undefined;
  const latestStatus =
    presentation.latestStatus?.sourceKey === sourceKey
      ? presentation.latestStatus.result
      : undefined;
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
    knownGoals: saved.hasSavedGoals === true,
    incomingBinding,
    current: !!binding && binding === saved.binding,
    locked: lastGoodData.locked,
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
  const { saved, presentation, sourceKey, source } = owner;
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
      presentation.refreshUnavailable ||
      (saved.failedAt > 0 && presentation.refreshed <= saved.failedAt) ||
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

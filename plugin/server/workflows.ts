import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  readAccountControlsDescriptor,
  validateAccountControlsDescriptor,
  type AccountControlsDescriptor,
} from "./account-controls-transport";
import { callBtw } from "./btw-transport";
import { attachWorktreeDiffStats } from "./worktree-diff-stats";
import { listWorktreeWorkspaces } from "./worktree-workspaces";
import { workflowUiPayload } from "./workflow-ui-payload";
import {
  workflowSnapshotSchema,
  worktreeRemovalPreviewSchema,
  workflowsStatusRpc,
  workflowsControlRpc,
  workflowsReviewRpc,
  goalReviewPreviewSchema,
  type WorkflowSnapshot,
} from "../shared/workflows";
export const readWorkflowsDescriptor = (agentId: string) =>
  readAccountControlsDescriptor(agentId, join(homedir(), ".pi", "paseo-bridge", "workflows"));
export const callWorkflows = (
  descriptor: AccountControlsDescriptor,
  request: Record<string, unknown>,
) => callBtw(descriptor, request, 5000, "workflows");
const responseSchema = workflowSnapshotSchema.extend({
  openPath: z.string().max(4096).optional(),
});

/** Surface the previous clear notice as a history item from older Pi runtimes. */
function archiveLegacyClearedGoal(snapshot: WorkflowSnapshot, agentId: string): WorkflowSnapshot {
  const prefix = "Goal cleared: ";
  if (!snapshot.notice?.startsWith(prefix)) return snapshot;
  const text = snapshot.notice.slice(prefix.length).trim().slice(0, 4000);
  if (!text) return { ...snapshot, notice: null };
  const completedGoals = [...(snapshot.completedGoals ?? [])];
  if (!completedGoals.some((goal) => goal.status === "cleared" && goal.text === text))
    completedGoals.push({
      id: `legacy-clear-${createHash("sha256").update(agentId).update(text).digest("hex").slice(0, 32)}`,
      text,
      status: "cleared",
      endedAt: 0,
      summary: null,
      tasks: [],
    });
  return { ...snapshot, notice: null, completedGoals: completedGoals.slice(-50) };
}
export function createWorkflowsHandlers(read = readWorkflowsDescriptor, call = callWorkflows) {
  const understood = new Map<string, boolean>();
  const binding = (d: AccountControlsDescriptor) =>
    `${d.sessionId}/${d.serviceEpoch}/${d.runtimeEpoch}`;
  const negotiated = (d: AccountControlsDescriptor, request: Record<string, unknown>) =>
    understood.get(binding(d))
      ? { ...request, clientCapabilities: { goalManagementV1: true } }
      : request;
  // A new binding (session, service or reconnected runtime) starts with a full snapshot.
  const snapshots = new Map<string, { binding: string; revision: string; result: any }>();
  async function snapshotRequest(d: AccountControlsDescriptor, includeWorktrees = false) {
    const key = JSON.stringify([d.agentId, includeWorktrees]);
    const entry = snapshots.get(key);
    const last = entry?.binding === binding(d) ? entry : undefined;
    const result = await call(d, {
      operation: "snapshot",
      sessionId: d.sessionId,
      serviceEpoch: d.serviceEpoch,
      includeWorktrees,
      previousRevision: last?.revision,
      clientCapabilities: { goalManagementV1: true },
    });
    if (result.unchanged) return last!.result;
    snapshots.set(key, { binding: binding(d), revision: result.revision, result });
    understood.set(binding(d), result?.capabilities?.goalManagementV1 === true);
    return result;
  }
  async function target(
    input: { agentId: string; workspaceId: string },
    context: PluginHandlerContext,
  ) {
    const current = await context.paseo.agents.ref(input.agentId).refresh();
    if (
      !current ||
      current.agent.id !== input.agentId ||
      current.agent.workspaceId !== input.workspaceId ||
      current.agent.provider !== "pi" ||
      current.agent.archivedAt
    )
      throw new Error("Workflow target no longer matches this Pi workspace");
  }
  async function recheck(
    input: { agentId: string; workspaceId: string },
    context: PluginHandlerContext,
    descriptor: AccountControlsDescriptor,
  ) {
    await target(input, context);
    const now = await read(input.agentId);
    if (
      !validateAccountControlsDescriptor(now, input.agentId) ||
      ["sessionId", "runtimeEpoch", "serviceEpoch", "capability"].some(
        (key) =>
          now[key as keyof AccountControlsDescriptor] !==
          descriptor[key as keyof AccountControlsDescriptor],
      )
    )
      throw new Error("Workflow session changed. Refresh");
  }
  return {
    review: async (input: RpcInput<typeof workflowsReviewRpc>, context: PluginHandlerContext) => {
      await target(input, context);
      const d = await read(input.agentId);
      if (
        !validateAccountControlsDescriptor(d, input.agentId) ||
        d.runtimeEpoch !== input.expectedRuntimeEpoch ||
        d.sessionId !== input.sessionId ||
        d.serviceEpoch !== input.serviceEpoch
      )
        throw new Error("Goal review session changed. Refresh");
      const result = (await call(d, {
        operation: "review",
        sessionId: input.sessionId,
        serviceEpoch: input.serviceEpoch,
        expectedGoalId: input.expectedGoalId,
        expectedEntryRevision: input.expectedEntryRevision,
        referenceId: input.referenceId,
        ...(input.question ? { question: input.question } : {}),
      })) as { sessionId?: string; serviceEpoch?: string; preview?: unknown };
      await recheck(input, context, d);
      if (result.sessionId !== d.sessionId || result.serviceEpoch !== d.serviceEpoch)
        throw new Error("Goal review identity changed");
      return goalReviewPreviewSchema.parse(result.preview);
    },
    status: async (input: RpcInput<typeof workflowsStatusRpc>, context: PluginHandlerContext) => {
      await target(input, context);
      const d = await read(input.agentId);
      if (!validateAccountControlsDescriptor(d, input.agentId))
        return {
          available: false,
          sessionId: null,
          runtimeEpoch: null,
          snapshot: null,
        };
      let snapshot = archiveLegacyClearedGoal(
        workflowSnapshotSchema.parse(
          workflowUiPayload(await snapshotRequest(d, input.includeWorktrees === true)),
        ),
        input.agentId,
      );
      if (input.includeWorktrees !== true)
        snapshot = {
          ...snapshot,
          worktrees: [],
          worktreeError: null,
          worktreeLoading: false,
          worktreeRepositoryCount: 0,
          worktreeContainer: false,
        };
      else if (snapshot.worktrees.length)
        snapshot = await attachWorktreeDiffStats(snapshot, input.workspaceId, context);
      await recheck(input, context, d);
      if (snapshot.sessionId !== d.sessionId || snapshot.serviceEpoch !== d.serviceEpoch)
        throw new Error("Workflow identity mismatch");
      return {
        available: true,
        sessionId: d.sessionId,
        runtimeEpoch: d.runtimeEpoch,
        snapshot,
      };
    },
    control: async (input: RpcInput<typeof workflowsControlRpc>, context: PluginHandlerContext) => {
      await target(input, context);
      const d = await read(input.agentId);
      if (
        !validateAccountControlsDescriptor(d, input.agentId) ||
        d.runtimeEpoch !== input.expectedRuntimeEpoch ||
        d.sessionId !== input.request.sessionId ||
        d.serviceEpoch !== input.request.serviceEpoch
      )
        throw new Error("Workflow target changed. No request sent");
      if (input.request.operation === "send" && input.request.value === true) {
        const state = workflowSnapshotSchema.parse(workflowUiPayload(await snapshotRequest(d)));
        if (state.sessionId !== d.sessionId || state.serviceEpoch !== d.serviceEpoch)
          throw new Error("Workflow identity mismatch");
        if (state.operationAction === "worktree.remove") {
          const preview = worktreeRemovalPreviewSchema.safeParse(state.worktreeRemovalPreview);
          if (
            state.dialog?.id !== input.request.dialogId ||
            state.operationId !== input.request.operationId ||
            state.protectedPaths.length !== 1 ||
            !preview.success ||
            preview.data.path !== state.protectedPaths[0] ||
            !input.request.confirmedLoss
          )
            throw new Error("Worktree removal preview changed. Review the losses again");
          await recheck(input, context, d);
        }
      }
      if (
        input.request.operation === "start" &&
        (input.request.management !== undefined || input.request.brief !== undefined) &&
        !understood.get(binding(d))
      )
        throw new Error("Refresh before editing Goal management");
      const result = responseSchema.parse(
        workflowUiPayload(await call(d, negotiated(d, input.request))),
      );
      await recheck(input, context, d);
      if (result.sessionId !== d.sessionId || result.serviceEpoch !== d.serviceEpoch)
        throw new Error("Workflow identity mismatch");
      let openedWorkspaceId: string | null = null;
      if (
        result.openPath &&
        input.request.operation === "start" &&
        input.request.action === "worktree.open"
      ) {
        if (result.openPath !== input.request.path)
          throw new Error("Worktree path changed. Refresh before opening");
        const parent = await context.paseo.workspaces.ref(input.workspaceId).refresh();
        if (!parent) throw new Error("Parent workspace is unavailable");
        await recheck(input, context, d);
        // Prefer the worker's existing workspace instead of allocating a new
        // tmux window on every click. Cwd is used only to find an explicit ID.
        const target = await realpath(result.openPath);
        let cursor: string | undefined;
        for (let page = 0; ; page++) {
          if (page >= 100) throw new Error("Workspace inventory is incomplete");
          const listed = await listWorktreeWorkspaces(context, parent.projectId, cursor);
          for (const workspace of listed.entries) {
            if (
              workspace.projectId === parent.projectId &&
              workspace.workspaceDirectory &&
              (await realpath(workspace.workspaceDirectory).catch(() => null)) === target
            ) {
              openedWorkspaceId = workspace.id;
              break;
            }
          }
          if (openedWorkspaceId || listed.pageInfo?.hasMore === false) break;
          if (!listed.pageInfo?.nextCursor || listed.pageInfo.nextCursor === cursor)
            throw new Error("Workspace inventory is incomplete");
          cursor = listed.pageInfo.nextCursor;
        }
        await recheck(input, context, d);
        if (!openedWorkspaceId) {
          const workspace = await context.paseo.workspaces.create({
            source: {
              kind: "directory",
              path: result.openPath,
              projectId: parent.projectId,
            },
            title: "Worktree",
            idempotencyKey: `pi-worktree:${input.agentId}:${d.serviceEpoch}:${input.request.requestId}`,
            requestId: input.request.requestId,
          });
          openedWorkspaceId = workspace.id;
        }
        await recheck(input, context, d);
      }
      const { openPath: _path, ...snapshot } = result;
      return { snapshot, openedWorkspaceId };
    },
  };
}

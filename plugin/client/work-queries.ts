import type { QueryClient } from "@tanstack/react-query";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import {
  harnessStatusRpc,
  harnessJobsListRpc,
  harnessSubagentsListRpc,
} from "../shared/harness-readonly";
import { readJobs } from "./jobs-pages";
import { readSubagents } from "./subagent-pages";

type Scope = { agentId: string; workspaceId: string; host: { id: string } };
type StatusCall = (
  input: RpcInput<typeof harnessStatusRpc>,
) => Promise<RpcOutput<typeof harnessStatusRpc>>;
type JobsCall = (
  input: RpcInput<typeof harnessJobsListRpc>,
) => Promise<RpcOutput<typeof harnessJobsListRpc>>;
type AgentsCall = (
  input: RpcInput<typeof harnessSubagentsListRpc>,
) => Promise<RpcOutput<typeof harnessSubagentsListRpc>>;
const staleTime = 5000;
type AgentSnapshot = RpcOutput<typeof harnessSubagentsListRpc> & {
  rootPartial: boolean;
  loadingMore: boolean;
};
const isFreshRootSnapshot = (snapshot: AgentSnapshot | undefined) =>
  snapshot?.state === "available" &&
  snapshot.stale !== true &&
  snapshot.rootPartial !== true &&
  snapshot.loadingMore !== true;

export function workStatusQuery(scope: Scope, call: StatusCall) {
  const { agentId, workspaceId, host } = scope;
  return {
    queryKey: ["harness-status", agentId, workspaceId, host.id],
    queryFn: () => call({ agentId, workspaceId }),
    staleTime,
  };
}
export function workJobsQuery(scope: Scope, session: string, epoch: string, call: JobsCall) {
  const { agentId, workspaceId, host } = scope;
  return {
    queryKey: ["harness-list", "jobs", agentId, workspaceId, session, epoch, host.id],
    queryFn: () =>
      readJobs((cursor) =>
        call({
          agentId,
          workspaceId,
          expectedSessionId: session,
          expectedRuntimeEpoch: epoch,
          limit: 50,
          ...(cursor ? { cursor } : {}),
        }),
      ),
    staleTime,
  };
}
export function workAgentsQuery(
  scope: Scope,
  session: string,
  epoch: string,
  call: AgentsCall,
  cache: Pick<QueryClient, "getQueryData" | "setQueryData">,
) {
  const { agentId, workspaceId, host } = scope;
  const queryKey = ["harness-list", "subagents", agentId, workspaceId, session, epoch, host.id];
  return {
    queryKey,
    queryFn: async (context?: { signal: AbortSignal }) => {
      const previous = cache.getQueryData<AgentSnapshot>(queryKey);
      const retained = previous?.state === "available" ? previous : undefined;
      const result = await readSubagents(
        async (cursor) => {
          const page = await call({
            agentId,
            workspaceId,
            expectedSessionId: session,
            expectedRuntimeEpoch: epoch,
            includeDescendants: true,
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          if (page.sessionId !== session) throw new Error("Subagent inventory changed");
          return page;
        },
        3500,
        (page) => {
          if (!context?.signal.aborted && !retained) cache.setQueryData(queryKey, page);
        },
      );
      return retained && !isFreshRootSnapshot(result) ? retained : result;
    },
    staleTime,
  };
}

/** One shot on chat focus; no polling until a Work view mounts. */
export async function prewarmWork(
  scope: Scope,
  cache: QueryClient,
  calls: { status: StatusCall; jobs: JobsCall; agents: AgentsCall },
) {
  const identity = await cache.fetchQuery(workStatusQuery(scope, calls.status));
  if (!identity.available || !identity.sessionId || !identity.runtimeEpoch) return;
  await Promise.all([
    cache.prefetchQuery(
      workJobsQuery(scope, identity.sessionId, identity.runtimeEpoch, calls.jobs),
    ),
    cache.prefetchQuery(
      workAgentsQuery(scope, identity.sessionId, identity.runtimeEpoch, calls.agents, cache),
    ),
  ]);
}

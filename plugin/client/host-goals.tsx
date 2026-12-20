import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { SidebarRow, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  useRpc,
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  type PluginAgentPanelProps,
} from "@getpaseo/plugin/client";
import { observeAgentDirectory, type DirectoryAgent } from "./agent-directory";
import { workflowsStatusRpc, workflowsControlRpc } from "../shared/workflows";
import { workflowOwnerQuery, workflowOwnerView, workflowOwnerPost } from "./workflow-controller";
import {
  goalOwnerCandidates,
  mergeHostGoals,
  routeHostGoal,
  limitOwnerReads,
} from "./host-goals-model";
import { GoalsOverview } from "./goals-overview";
import { GoalDetailsBody } from "./workflows";
import { goalNeeds } from "./goals-overview-model";
import { Metadata } from "./presentation";
import { harnessSubagentsListRpc } from "../shared/harness-readonly";
import { readSubagents } from "./subagent-pages";
import { goalAgentEvidence } from "../shared/goal-agent";
import { treeAttemptKey } from "../shared/subagent-tree";

type WorkerProps = Pick<
  PluginAgentPanelProps,
  "agentId" | "workspaceId" | "host" | "theme" | "layout" | "navigation"
>;
function useHostGoalOwners(
  client: PluginClientContext,
  hostId: string,
  openWorkspace?: (id: string) => void,
) {
  const [catalogue, setCatalogue] = useState<{
    agents: DirectoryAgent[];
    ready: boolean;
    error?: string;
  }>({ agents: [], ready: false });
  useEffect(
    () =>
      observeAgentDirectory(client, {
        snapshot: (agents) => setCatalogue({ agents, ready: true }),
        upsert: (agent) =>
          setCatalogue((old) => ({
            ...old,
            agents: [...old.agents.filter((item) => item.id !== agent.id), agent],
          })),
        remove: (id) =>
          setCatalogue((old) => ({ ...old, agents: old.agents.filter((item) => item.id !== id) })),
        unavailable: (error) => setCatalogue((old) => ({ ...old, error })),
      }),
    [client],
  );
  const owners = goalOwnerCandidates(catalogue.agents).sort(
    (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
  const currentOwners = useRef(owners),
    alive = useRef(true);
  currentOwners.current = owners;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [, update] = useState(0);
  const redraw = () => {
    if (alive.current) update((n) => n + 1);
  };
  const status = useRpc(workflowsStatusRpc),
    control = useRpc(workflowsControlRpc);
  const limited = useMemo(() => limitOwnerReads(), [hostId]);
  const controllers = owners.map((owner) =>
    workflowOwnerQuery(
      { hostId, agentId: owner.agentId, workspaceId: owner.workspaceId ?? "" },
      (target) =>
        limited(() =>
          owner.archivedAt || !owner.workspaceId
            ? Promise.resolve({
                available: false,
                sessionId: null,
                runtimeEpoch: null,
                snapshot: null,
              })
            : status(target),
        ),
    ),
  );
  const queries = useQueries({
    queries: controllers.map((owner) => ({ ...owner.options, retry: false })),
  });
  const views = controllers.map((owner, i) => {
    const view = workflowOwnerView(owner, queries[i]);
    return { ...view, locked: view.locked || !!owners[i].archivedAt || !owners[i].workspaceId };
  });
  const posts = new Map(
    controllers.map((owner, i) => [
      owners[i].id,
      workflowOwnerPost(owner, views[i], {
        isCurrent: () =>
          alive.current &&
          currentOwners.current.some(
            (current) =>
              current.id === owners[i].id &&
              current.workspaceId === owner.source.workspaceId &&
              !current.archivedAt,
          ),
        redraw,
        refetch: () => queries[i].refetch(),
        control,
        openWorkspace,
      }),
    ]),
  );
  const rows = owners.map((owner, i) => {
    const view = views[i],
      query = queries[i];
    const error = owner.archivedAt
      ? "Archived conversation; saved Goals unavailable."
      : !owner.workspaceId
        ? "Conversation has no workspace; saved Goals unavailable."
        : query.isError
          ? "Workflow query failed; any retained Goals are read-only."
          : controllers[i].saved.refreshUnavailable
            ? "Owner unavailable; any retained Goals are read-only."
            : !query.isPending &&
                (!view.snapshot?.delegatedGoals ||
                  view.snapshot.capabilities?.delegatedGoals !== true)
              ? "Saved Goals service unavailable for this conversation."
              : undefined;
    return {
      owner,
      snapshot: view.snapshot,
      loading: !error && query.isPending && !view.snapshot,
      error,
    };
  });
  return { catalogue, owners, controllers, views, posts, merged: mergeHostGoals(rows) };
}

/** Host-local registry presentation; never uses Work's selected owner. */
export function contributeHostGoals(
  client: PluginClientContext,
  renderWorkers: (props: WorkerProps) => ReactNode,
) {
  // Paseo's HostFilter selects the installation and preserves params. Keep the
  // whole scope keyed by props.host, so no owner/filter/detail state crosses hosts.
  function HostGoalsScreen(props: PluginScreenProps) {
    return <HostGoalsContent key={props.host.id} {...props} />;
  }
  function HostGoalsContent(props: PluginScreenProps) {
    const state = useHostGoalOwners(
      client,
      props.host.id,
      props.navigation?.openWorkspace
        ? (id) => props.navigation!.openWorkspace({ workspaceId: id, serverId: props.host.id })
        : undefined,
    );
    const { merged } = state;
    const listAgents = useRpc(harnessSubagentsListRpc);
    const workers = useQueries({
      queries: state.controllers.map((owner, i) => ({
        queryKey: [
          "harness-list",
          "subagents",
          owner.source.agentId,
          owner.source.workspaceId,
          state.views[i].data?.sessionId,
          state.views[i].data?.runtimeEpoch,
          props.host.id,
        ],
        enabled:
          !state.views[i].locked &&
          !!state.views[i].data &&
          !!state.views[i].snapshot?.delegatedGoals?.entries.some((entry) => entry.child),
        queryFn: () =>
          readSubagents((cursor) =>
            listAgents({
              agentId: owner.source.agentId,
              workspaceId: owner.source.workspaceId,
              expectedSessionId: state.views[i].data!.sessionId,
              expectedRuntimeEpoch: state.views[i].data!.runtimeEpoch,
              includeDescendants: true,
              limit: 50,
              ...(cursor ? { cursor } : {}),
            }),
          ),
        refetchInterval: 5000,
      })),
    });
    const workerCounts: Record<string, number> = {};
    state.controllers.forEach((owner, i) => {
      const inventory = workers[i],
        view = state.views[i];
      if (
        view.locked ||
        !view.data ||
        inventory.isError ||
        inventory.data?.state !== "available" ||
        inventory.data.stale ||
        inventory.data.hierarchyPartial
      )
        return;
      for (const goal of view.snapshot?.delegatedGoals?.entries ?? []) {
        if (!goal.child) continue;
        const coordinator = goalAgentEvidence(
          goal.child,
          { ...owner.source, sessionId: view.data.sessionId, runtimeEpoch: view.data.runtimeEpoch },
          inventory.data.items,
          true,
        );
        if (coordinator)
          workerCounts[goal.id] = new Set(
            inventory.data.items
              .filter((row) => row.parentKey === treeAttemptKey(coordinator))
              .map((row) => row.childId),
          ).size;
      }
    });
    const colors = props.theme.colors;
    return (
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ gap: 6, paddingHorizontal: props.layout.compact ? 12 : 24, paddingTop: 10 }}>
          <Metadata colors={colors}>
            Host · {props.host.label} · {merged.loadedOwners.length} owners with loaded Goals
          </Metadata>
          {state.catalogue.error ? (
            <Metadata colors={colors} alert>
              {state.catalogue.error}
            </Metadata>
          ) : null}
          {!state.catalogue.ready || merged.loading.length ? (
            <Metadata colors={colors}>
              Loading owner conversations
              {merged.loading.length ? ` · ${merged.loading.length} remaining` : "…"}
            </Metadata>
          ) : null}
          {merged.failures.length ? (
            <View testID="goal-owner-failures" style={{ gap: 4 }}>
              <Metadata colors={colors} alert>
                Owner coverage incomplete · {merged.failures.length} unavailable
              </Metadata>
              <ScrollView style={{ maxHeight: 112 }} contentContainerStyle={{ gap: 4 }}>
                {merged.failures.map(({ owner, error }) => (
                  <Text
                    key={owner.id}
                    testID={`goal-owner-failed-${owner.id}`}
                    style={{ color: colors.statusWarning, fontSize: 12 }}
                  >
                    {owner.title} · {error}
                  </Text>
                ))}
              </ScrollView>
            </View>
          ) : null}
          {state.catalogue.ready && !merged.loading.length && !merged.entries.length ? (
            <Metadata colors={colors}>
              No saved Goals available on this host. Conversations without the bridge/Goals service
              are listed as unavailable.
            </Metadata>
          ) : null}
        </View>
        <GoalsOverview
          key={props.host.id}
          entries={merged.entries}
          owners={merged.owners}
          ownerOf={merged.byGoal}
          colors={colors}
          compact={props.layout.compact}
          locked
          executionAvailable={false}
          workerCounts={workerCounts}
          goalState={(goal) => {
            const index = state.owners.findIndex(
              (owner) => owner.id === merged.byGoal.get(goal.id)?.id,
            );
            return {
              locked:
                index < 0 ||
                state.views[index].locked ||
                state.views[index].snapshot?.capabilities?.delegatedGoals !== true ||
                !!state.views[index].snapshot?.busy ||
                !!state.views[index].snapshot?.dialog,
              executionAvailable:
                index >= 0 &&
                state.views[index].snapshot?.capabilities?.delegatedGoalExecution === true,
            };
          }}
          post={(fields) => routeHostGoal(fields, merged.byGoal, state.posts)}
          renderDetail={(id, close, relatedGoals) => {
            const owner = merged.byGoal.get(id);
            return owner ? (
              <GoalDetailsBody
                key={JSON.stringify([props.host.id, owner.id, id])}
                {...props}
                agentId={owner.agentId}
                workspaceId={owner.workspaceId!}
                selectedGoalId={id}
                ownerLocked={
                  state.views[state.owners.findIndex((source) => source.id === owner.id)]?.locked ??
                  true
                }
                onSelectGoal={(next) => {
                  if (!next) close();
                }}
                relatedGoals={relatedGoals}
                renderCoordinatorWorkers={(target) => renderWorkers({ ...props, ...target })}
              />
            ) : null;
          }}
        />
      </View>
    );
  }
  function HostGoalsSidebar(props: PluginSidebarItemProps) {
    return <HostGoalsSidebarContent key={props.host.id} {...props} />;
  }
  function HostGoalsSidebarContent(props: PluginSidebarItemProps) {
    const state = useHostGoalOwners(client, props.host.id);
    const count = goalNeeds(state.merged.entries).length;
    const incomplete =
      !state.catalogue.ready ||
      !!state.catalogue.error ||
      state.merged.loading.length > 0 ||
      state.merged.failures.length > 0;
    return (
      <SidebarRow
        icon="Target"
        label="Goals"
        active={props.currentScreen?.screenId === "goals"}
        onPress={() => props.openScreen({ screenId: "goals" })}
        trailing={
          count || incomplete ? (
            <Text
              accessibilityLabel={`${count} loaded Needs-you items${incomplete ? "; owner coverage incomplete" : ""}`}
              style={{
                color: props.theme.colors.statusWarning,
                fontSize: 12,
                paddingHorizontal: 6,
              }}
            >
              {incomplete ? (count ? `${count}+` : "?") : count}
            </Text>
          ) : null
        }
      />
    );
  }
  const stops = [
    client.addScreen({ id: "goals", title: "Goals", Component: HostGoalsScreen }),
    client.addSidebarHeaderItem({ id: "goals", title: "Goals", Component: HostGoalsSidebar }),
    client.addCommandCenterItem({
      id: "open-goals",
      title: "Open Goals",
      icon: "Target",
      keywords: ["goals", "board", "dependencies", "owners"],
      context: "global",
      onSelect(context) {
        context.openScreen({ screenId: "goals" });
      },
    }),
  ];
  return () => stops.reverse().forEach((stop) => stop());
}

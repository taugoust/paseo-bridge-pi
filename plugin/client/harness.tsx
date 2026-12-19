import { observeAgentDirectory, retainContribution } from "./agent-directory";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { readJobs } from "./jobs-pages";
import { readSubagents } from "./subagent-pages";
import { orderTaskTree, taskGroupKey, treeAttemptKey } from "../shared/subagent-tree";
import { treeConnectors, type TreeAnchor } from "../shared/tree-connectors";
import { groupSubagentAttempts, attemptIdentity } from "./subagent-attempts";
import { Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { Icon, ScrollView } from "@getpaseo/plugin/client/react-native";
import {
  useAgent,
  useAgents,
  useRpc,
  useSettings,
  useTabState,
  type PluginAgentPanelProps,
  type PluginClientContext,
  type PluginWorkspacePanelProps,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import * as pluginClient from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { z } from "zod";

type TerminalRef = { readonly id: string; readonly hostId: string };
type PaseoTerminals = { terminals: { ref(ref: TerminalRef): { focus?: () => void } } };
type WorkspaceLayoutState = {
  focusedTabId: string | null;
  tabs: readonly {
    id: string;
    panelId: string;
    params: Readonly<Record<string, string | number | undefined>>;
  }[];
};
// Older apps export neither hook. The export set is fixed per installation, so which hooks
// run never changes between renders.
const pluginClientApi = pluginClient as {
  usePaseo?: () => PaseoTerminals;
  useTerminals?: (query: { hosts: string[] }) => readonly TerminalRef[];
  useWorkspaceLayout?: <Selection>(
    workspaceId: string,
    selector: (state: WorkspaceLayoutState) => Selection,
  ) => Selection;
};
const canOpenTerminals = !!pluginClientApi.usePaseo && !!pluginClientApi.useTerminals;

/** Opens a running job's terminal tab. Paseo only focuses terminals by the reference it hands
 * out itself, so the button finds the job's tab in Paseo's own terminal list. */
function JobOpenButton({
  hostId,
  terminalId,
  colors,
  onError,
}: {
  hostId: string;
  terminalId: string;
  colors: PluginWorkspacePanelProps["theme"]["colors"];
  onError(message: string | undefined): void;
}) {
  const paseo = pluginClientApi.usePaseo!();
  let ref: TerminalRef | undefined;
  try {
    ref = pluginClientApi.useTerminals!({ hosts: [hostId] }).find((item) => item.id === terminalId);
  } catch {
    // Paseo couldn't list this host's terminals. Show no button rather than break the list.
    ref = undefined;
  }
  if (!ref) return null;
  return (
    <NativeButton
      colors={colors}
      label="Open"
      style={{ paddingVertical: 2, paddingHorizontal: 10 }}
      onPress={() => {
        onError(undefined);
        try {
          paseo.terminals.ref(ref!).focus?.();
        } catch {
          onError("Could not open the job's tab. Open it from the tab bar instead.");
        }
      }}
    />
  );
}

import {
  harnessStatusRpc,
  harnessJobsListRpc,
  harnessJobsOutputRpc,
  harnessSubagentsListRpc,
  harnessSubagentReportRpc,
} from "../shared/harness-readonly";

import { ForegroundTasksSection } from "./foreground-tasks";
import {
  WorktreesPanel,
  WorktreesSection,
  WorkflowsSection,
  WorkflowsPanel,
  GoalsScreenBody,
} from "./workflows";
import { foregroundTasksStatusRpc } from "../shared/foreground-tasks";
import { statusPresentation } from "./status-presentation";
import { isActiveAgent, isActiveWorkStatus } from "../shared/work-display";
import { isDormantIndependentAgent } from "../shared/independent-state";
import { WorkStatusRing } from "./work-status-ring";
import { Metadata, NativeButton, NativeRow, OutputWell } from "./presentation";
import { TabStrip } from "./goal-ticket-ui";
import {
  WorkColumn,
  WorkEmpty,
  CompletedHeading,
  ListDivider,
  OutcomeIcon,
  timeAgo,
} from "./work-layout";
import { HarnessChecks, subagentChecks } from "./harness-checks";
import {
  createAgentConversationTabs,
  WorkerConversation,
  type AgentConversationTarget,
} from "./agent-conversation";

import { createWorkTabState, mostRecentWorkSource, orderWorkSources } from "./work-tab";
import { workSourceSettings } from "../shared/work-source";
import { nativeChildTitle, type ChildTitleRow } from "../shared/existing-child-identity";
type ChildTitleResolver = (row: ChildTitleRow) => string;

type Kind = "jobs" | "subagents";
type Selection = {
  id: string;
  session: string;
  epoch: string;
  attemptIdentity?: string;
  taskId?: string;
  childId?: string;
  attempt?: number;
};

function isLaunching(row: { status: string; runtimeId: string | null }): boolean {
  return !row.runtimeId && ["pending", "starting", "launching"].includes(row.status);
}

/** A launching worker has no runtime yet, so it is selected by task, child and attempt. */
function attemptSelection(
  row: Parameters<typeof attemptIdentity>[0] & { status: string; runtimeId: string | null },
): Partial<Selection> {
  if (!isLaunching(row)) return { attemptIdentity: attemptIdentity(row) };
  return { taskId: row.taskId, childId: row.childId, attempt: row.attempt };
}

function sameSelection(
  selected: Selection | null,
  row: Parameters<typeof attemptIdentity>[0],
): boolean {
  return (
    !!selected &&
    (selected.attemptIdentity === attemptIdentity(row) ||
      (selected.taskId === row.taskId &&
        selected.childId === row.childId &&
        selected.attempt === row.attempt))
  );
}

type Agent = {
  id: string;
  workspaceId?: string | null;
  provider?: string;
  archivedAt?: string | null;
  title?: string | null;
  lastActivityAt?: string;
};

/** Registration is local. Queries run only for a mounted button or open view. */
export function contributeHarness(client: PluginClientContext) {
  return retainContribution(client, "work", () => registerHarness(client));
}

function registerHarness(client: PluginClientContext) {
  const entries = new Map<
    string,
    {
      workspaceId: string;
      title?: string | null;
      lastActivityAt?: string;
    }
  >();
  // Titles and controls share the same background-inclusive inventory.
  const nativeTitles = new Map<string, { workspaceId: string; title?: string | null }>();
  let stopped = false;
  const conversations = createAgentConversationTabs(client);
  const work = createWorkTabState();
  let hydrated = false;
  const saving = new Map<string, number>();
  const retries = new Set<ReturnType<typeof setTimeout>>();
  const retry = (run: () => void) => {
    if (stopped) return;
    const timer = setTimeout(() => {
      retries.delete(timer);
      if (!stopped) run();
    }, 5000);
    retries.add(timer);
  };
  function WorkPanel(props: PluginWorkspacePanelProps & { goalsScreen?: boolean }) {
    const [scopeOpen, setScopeOpen] = useState(false);
    const settings = useSettings(workSourceSettings);
    const [, refresh] = useState(0);
    useEffect(() => {
      const unsubscribe = work.subscribe(() => refresh((value) => value + 1));
      refresh((value) => value + 1);
      return unsubscribe;
    }, []);
    const workspaceId = props.workspaceId;
    const focusedAgentId = pluginClientApi.useWorkspaceLayout?.(workspaceId, (state) => {
      const focusedTab = state.tabs.find((tab) => tab.id === state.focusedTabId);
      return focusedTab?.panelId === "paseo/agent" && typeof focusedTab.params.agentId === "string"
        ? focusedTab.params.agentId
        : null;
    });
    const choices = orderWorkSources(
      [...entries.entries()]
        .filter(([, entry]) => entry.workspaceId === workspaceId)
        .map(([id, entry]) => ({ id, entry, lastActivityAt: entry.lastActivityAt })),
    ).map(({ id, entry }) => [id, entry] as const);
    const selectedAgentId = work.selected(workspaceId);
    const focusedEntry = focusedAgentId ? entries.get(focusedAgentId) : undefined;
    const followsFocusedAgent = focusedEntry?.workspaceId === workspaceId;
    const selectedEntry = selectedAgentId ? entries.get(selectedAgentId) : undefined;
    const mostRecentAgentId = mostRecentWorkSource(
      choices.map(([id, entry]) => ({ id, lastActivityAt: entry.lastActivityAt })),
    )?.id;
    const preferredAgentId =
      props.goalsScreen && selectedEntry?.workspaceId === workspaceId
        ? selectedAgentId
        : focusedEntry?.workspaceId === workspaceId
          ? focusedAgentId
          : work.explicit(workspaceId) && selectedEntry?.workspaceId === workspaceId
            ? selectedAgentId
            : (mostRecentAgentId ??
              (selectedEntry?.workspaceId === workspaceId ? selectedAgentId : choices[0]?.[0]));
    const agentId = preferredAgentId;
    const currentSource = useRef(agentId);
    currentSource.current = agentId;
    useEffect(() => {
      if (settings.status !== "ready" || !hydrated || stopped) return;
      if (!work.claimed(workspaceId)) {
        work.claim(workspaceId);
        const hint = settings.values.sources.find(
          (source) => source.hostId === props.host.id && source.workspaceId === workspaceId,
        );
        const entry = hint && entries.get(hint.agentId);
        if (hint && entry?.workspaceId === workspaceId) {
          const current = () =>
            !stopped &&
            !work.explicit(workspaceId) &&
            entries.get(hint.agentId) === entry &&
            entry.workspaceId === workspaceId;
          const restore = () => {
            if (!current()) return;
            void client
              .rpc(harnessStatusRpc, { agentId: hint.agentId, workspaceId })
              .then((identity) => {
                if (!current()) return;
                if (!identity.available || !identity.sessionId) {
                  retry(restore);
                  return;
                }
                if (identity.sessionId === hint.sessionId)
                  work.select(workspaceId, hint.agentId, true);
              })
              .catch(() => {
                if (current()) retry(restore);
              });
          };
          restore();
        }
      }
      const explicit = work.explicit(workspaceId);
      if (!agentId || !explicit || saving.get(workspaceId) === explicit) return;
      const entry = entries.get(agentId);
      if (entry?.workspaceId !== workspaceId) return;
      saving.set(workspaceId, explicit);
      const current = () =>
        !stopped &&
        work.explicit(workspaceId) === explicit &&
        work.selected(workspaceId) === agentId &&
        entries.get(agentId) === entry;
      void client
        .rpc(harnessStatusRpc, { agentId, workspaceId })
        .then(async (identity) => {
          if (!current()) return;
          if (!identity.available || !identity.sessionId) {
            retry(() => {
              if (current()) {
                saving.delete(workspaceId);
                work.refresh();
              }
            });
            return;
          }
          // Merge only this host/workspace. Revision conflicts preserve other
          // clients' hints rather than overwriting their concurrent writes.
          const sources = settings.values.sources.filter(
            (source) => source.hostId !== props.host.id || source.workspaceId !== workspaceId,
          );
          const saved = await settings.save(
            {
              sources: [
                ...sources,
                {
                  hostId: props.host.id,
                  workspaceId,
                  agentId,
                  sessionId: identity.sessionId,
                },
              ],
            },
            settings.revision,
          );
          if (!saved && current()) {
            await settings.reload();
            retry(() => {
              if (current()) {
                saving.delete(workspaceId);
                work.refresh();
              }
            });
          }
        })
        .catch(() => {
          if (current())
            retry(() => {
              if (current()) {
                saving.delete(workspaceId);
                work.refresh();
              }
            });
        });
    });
    useEffect(() => {
      if (agentId && work.selected(workspaceId) !== agentId)
        work.select(workspaceId, agentId, true);
    }, [agentId, workspaceId]);
    const pickerChoices = props.goalsScreen
      ? orderWorkSources(
          [...entries].map(([id, entry]) => ({ id, entry, lastActivityAt: entry.lastActivityAt })),
        ).map(({ id, entry }) => [id, entry] as const)
      : choices;
    const sourcePicker = (
      props.goalsScreen ? scopeOpen && pickerChoices.length > 1 : !followsFocusedAgent
    ) ? (
      <View style={{ maxHeight: 180, paddingHorizontal: 12, paddingTop: 8 }}>
        <Metadata colors={props.theme.colors}>Choose a Pi conversation</Metadata>
        {pickerChoices.length ? (
          <ScrollView style={{ maxHeight: 144 }}>
            {pickerChoices.map(([id, entry]) => (
              <NativeRow
                key={id}
                colors={props.theme.colors}
                title={entry.title || "Untitled conversation"}
                detail={id === agentId ? "Selected" : undefined}
                selected={id === agentId}
                onPress={() => {
                  work.select(entry.workspaceId, id);
                  if (props.goalsScreen) {
                    setScopeOpen(false);
                    if (entry.workspaceId !== workspaceId)
                      client.openScreen({
                        screenId: "goals",
                        params: { workspaceId: entry.workspaceId },
                      });
                  }
                }}
                accessibilityLabel={`Work source ${entry.title || "Untitled conversation"}`}
                style={{ paddingVertical: 6 }}
              />
            ))}
          </ScrollView>
        ) : (
          <Metadata colors={props.theme.colors}>
            No Pi conversations are available in this workspace.
          </Metadata>
        )}
      </View>
    ) : null;
    if (!agentId) {
      return (
        <View style={{ flex: 1 }}>
          {sourcePicker}
          <View style={{ flex: 1, padding: 16 }}>
            <Metadata colors={props.theme.colors}>
              Work will appear when a Pi conversation is available.
            </Metadata>
          </View>
        </View>
      );
    }
    const entry = entries.get(agentId);
    const current = () =>
      !stopped &&
      currentSource.current === agentId &&
      entries.get(agentId) === entry &&
      entry?.workspaceId === workspaceId;
    if (props.goalsScreen)
      return (
        <View style={{ flex: 1 }}>
          {pickerChoices.length > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Choose Goal owner"
              onPress={() => setScopeOpen(!scopeOpen)}
              style={{ paddingHorizontal: 24, paddingTop: 12 }}
            >
              <Metadata colors={props.theme.colors}>Scope · {entry?.title || agentId} ▾</Metadata>
            </Pressable>
          ) : null}
          {sourcePicker}
          <GoalsScreenBody
            key={agentId}
            {...props}
            agentId={agentId}
            renderCoordinatorWorkers={(target) => <CoordinatorWorkers {...props} {...target} />}
            onOpenWorkspace={(id) =>
              conversations.openWorkspace({ workspaceId: id, serverId: props.host.id })
            }
          />
        </View>
      );
    return (
      <View style={{ flex: 1 }}>
        {sourcePicker}
        <WorkOverview
          {...props}
          key={JSON.stringify([props.host.id, workspaceId, agentId])}
          context="agent"
          agentId={agentId}
          tab={props.tab}
          openGoals={() => {
            work.select(workspaceId, agentId);
            client.openScreen({ screenId: "goals", params: { workspaceId } });
          }}
          opened={work.opened(workspaceId, agentId)}
          sourceVersion={work.version(workspaceId, agentId)}
          sourceTitle={entry?.title || "Conversation work"}
          resolveChildTitle={(row) => nativeChildTitle(row, (id) => nativeTitles.get(id))}
          openConversation={async (target) => {
            if (!current() || target.hostId !== props.host.id)
              throw new Error("The source conversation is no longer selected.");
            await conversations.open(target, current);
          }}
          openWorkspace={(id) => {
            if (current())
              conversations.openWorkspace({ workspaceId: id, serverId: props.host.id });
          }}
        />
      </View>
    );
  }
  // Screen and sidebar use the Work tab's exact owner selection. No portfolio
  // aggregation: choose one workspace/source, then query that owner's workflow.
  function screenWorkspace() {
    const sources = [...entries].map(([id, entry]) => ({ id, ...entry }));
    return orderWorkSources(sources).sort(
      (a, b) => (work.explicit(b.workspaceId) ?? 0) - (work.explicit(a.workspaceId) ?? 0),
    )[0]?.workspaceId;
  }
  function GoalsScreen(props: PluginScreenProps) {
    const [, refresh] = useState(0);
    useEffect(() => work.subscribe(() => refresh((n) => n + 1)), []);
    const workspaceId = props.params.workspaceId ?? screenWorkspace();
    if (!workspaceId)
      return (
        <WorkEmpty
          colors={props.theme.colors}
          icon="Target"
          title="No Goal owner selected"
          hint="Open a Pi conversation to see its Goals."
        />
      );
    return (
      <WorkPanel
        {...props}
        workspaceId={workspaceId}
        context="workspace"
        params={{}}
        revision={0}
        tab={{ state: undefined, setState() {}, setModified() {} }}
        goalsScreen
      />
    );
  }
  function GoalsSidebar(props: PluginSidebarItemProps) {
    const [, refresh] = useState(0);
    useEffect(() => work.subscribe(() => refresh((n) => n + 1)), []);
    const workspaceId = props.currentScreen?.params.workspaceId ?? screenWorkspace();
    const choices = [...entries].filter(([, entry]) => entry.workspaceId === workspaceId);
    const agentId = workspaceId
      ? (work.selected(workspaceId) ??
        mostRecentWorkSource(choices.map(([id, entry]) => ({ id, ...entry })))?.id ??
        choices[0]?.[0])
      : undefined;
    return (
      <SidebarRow
        icon="Target"
        label="Goals"
        active={props.currentScreen?.screenId === "goals"}
        onPress={() =>
          props.openScreen({ screenId: "goals", params: workspaceId ? { workspaceId } : {} })
        }
        trailing={
          workspaceId && agentId ? (
            <GoalsScreenBody {...props} agentId={agentId} workspaceId={workspaceId} badgeOnly />
          ) : null
        }
      />
    );
  }
  const panels = [
    client.addScreen({ id: "goals", title: "Goals", Component: GoalsScreen }),
    client.addSidebarHeaderItem({ id: "goals", title: "Goals", Component: GoalsSidebar }),
    client.addCommandCenterItem({
      id: "open-goals",
      title: "Open Goals",
      icon: "Target",
      keywords: ["goals", "board", "dependencies"],
      context: "global",
      onSelect(context) {
        const workspaceId = screenWorkspace();
        context.openScreen({ screenId: "goals", params: workspaceId ? { workspaceId } : {} });
      },
    }),
    client.addWorkspacePanel({
      id: "work",
      title: "Work",
      icon: "Briefcase",
      context: "workspace",
      locations: ["explorer"],
      Component: WorkPanel,
    }),
    client.addCommandCenterItem({
      id: "open-work",
      title: "Open Work",
      icon: "Briefcase",
      keywords: ["work", "jobs", "agents", "worktrees", "goals"],
      context: "workspace",
      onSelect(context) {
        const commandContext = context as typeof context & {
          workspaceLayout?: {
            workspaceId: string;
            get(): WorkspaceLayoutState;
            open(
              target: { panelId: string },
              options: { placement: { type: "explorer" } },
            ): { tabId: string };
            move(tabId: string, placement: { type: "explorer" }): unknown;
            focus(tabId: string): void;
            explorer: { show(): void };
          };
          openPanel?: (id: string, options: { location: "explorer" }) => void;
        };
        const layout = commandContext.workspaceLayout;
        if (layout?.open) {
          const state = layout.get();
          const existingWorkTab = state.tabs.find(
            (tab) => tab.panelId === "paseo-permission-gate/work",
          );
          const focusedTab = state.tabs.find((tab) => tab.id === state.focusedTabId);
          const agentId =
            focusedTab?.panelId === "paseo/agent" && typeof focusedTab.params.agentId === "string"
              ? focusedTab.params.agentId
              : undefined;
          const entry = agentId ? entries.get(agentId) : undefined;
          if (agentId && entry?.workspaceId === layout.workspaceId) {
            work.open(layout.workspaceId, agentId);
            work.select(layout.workspaceId, agentId);
          }
          let workTabId: string;
          if (existingWorkTab) {
            layout.move(existingWorkTab.id, { type: "explorer" });
            workTabId = existingWorkTab.id;
          } else {
            workTabId = layout.open({ panelId: "work" }, { placement: { type: "explorer" } }).tabId;
          }
          layout.explorer.show();
          layout.focus(workTabId);
        } else {
          commandContext.openPanel?.("work", { location: "explorer" });
        }
      },
    }),
    client.addWorkspacePanel({
      id: "harness-jobs",
      title: "Background jobs",
      icon: "Terminal",
      context: "agent",
      locations: ["workspace"],
      Component: JobsPanel,
    }),
    client.addWorkspacePanel({
      id: "harness-subagents",
      title: "Subagents",
      icon: "Users",
      context: "agent",
      locations: ["workspace"],
      Component: SubagentsPanel,
    }),
    client.addWorkspacePanel({
      id: "pi-worktrees",
      title: "Worktrees",
      icon: "GitBranch",
      context: "agent",
      locations: ["workspace"],
      Component: WorktreesPanel,
    }),
    client.addWorkspacePanel({
      id: "pi-workflows",
      title: "Goals",
      icon: "Workflow",
      context: "agent",
      locations: ["workspace"],
      Component: WorkflowsPanel,
    }),
  ];
  const remove = (id: string) => {
    const entry = entries.get(id);
    entries.delete(id);
    if (entry) {
      work.remove(entry.workspaceId, id);
      work.refresh();
    }
  };
  const register = (agent: Agent) => {
    if (stopped) return;
    if (
      agent.provider !== "pi" ||
      agent.archivedAt ||
      !agent.workspaceId ||
      isDormantIndependentAgent(agent)
    ) {
      remove(agent.id);
      return;
    }
    const existing = entries.get(agent.id);
    if (existing?.workspaceId === agent.workspaceId) {
      if (existing.title !== agent.title || existing.lastActivityAt !== agent.lastActivityAt) {
        existing.title = agent.title;
        existing.lastActivityAt = agent.lastActivityAt;
        work.refresh();
      }
      return;
    }
    remove(agent.id);
    const workspaceId = agent.workspaceId;
    entries.set(agent.id, {
      workspaceId,
      title: agent.title,
      lastActivityAt: agent.lastActivityAt,
    });
    work.refresh();
  };
  const updateNativeTitle = (agent: Agent) => {
    if (stopped) return;
    const old = nativeTitles.get(agent.id);
    if (agent.provider !== "pi" || agent.archivedAt || !agent.workspaceId) {
      if (nativeTitles.delete(agent.id)) work.refresh();
      return;
    }
    if (old?.workspaceId === agent.workspaceId && old.title === agent.title) return;
    nativeTitles.set(agent.id, { workspaceId: agent.workspaceId, title: agent.title });
    work.refresh();
  };
  const stopDirectory = observeAgentDirectory(client, {
    snapshot: (agents) => {
      const ids = new Set(agents.map((agent) => agent.id));
      for (const id of nativeTitles.keys()) if (!ids.has(id)) nativeTitles.delete(id);
      for (const id of entries.keys()) if (!ids.has(id)) remove(id);
      for (const agent of agents) {
        updateNativeTitle(agent);
        register(agent);
      }
      hydrated = true;
      work.refresh();
    },
    upsert: (agent) => {
      updateNativeTitle(agent);
      register(agent);
    },
    remove: (id) => {
      nativeTitles.delete(id);
      remove(id);
      work.refresh();
    },
  });
  return () => {
    stopped = true;
    stopDirectory();
    nativeTitles.clear();
    for (const timer of retries) clearTimeout(timer);
    for (const id of entries.keys()) remove(id);
    panels.forEach((dispose) => dispose());
    conversations.dispose();
  };
}

function JobsPanel(props: PluginAgentPanelProps) {
  return <HarnessPanel {...props} kind="jobs" />;
}
function SubagentsPanel(props: PluginAgentPanelProps) {
  return <HarnessPanel {...props} kind="subagents" />;
}
/** The same owner-bound worker tree used by Work, scoped to a resolved coordinator. */
export function CoordinatorWorkers(
  props: Pick<
    PluginAgentPanelProps,
    "agentId" | "workspaceId" | "host" | "theme" | "layout" | "navigation"
  >,
) {
  return (
    <HarnessPanel
      {...props}
      context="agent"
      params={{ agentId: props.agentId }}
      revision={0}
      tab={{ state: undefined, setState() {}, setModified() {} }}
      kind="subagents"
      embedded
    />
  );
}
type JobScope = { agentId: string; workspaceId: string; host: { id: string } };
function useWorkSummary(
  { agentId, workspaceId, host }: JobScope,
  options: { includeAgents?: boolean } = {},
) {
  const statusCall = useRpc(harnessStatusRpc),
    jobsCall = useRpc(harnessJobsListRpc),
    agentsCall = useRpc(harnessSubagentsListRpc),
    foregroundCall = useRpc(foregroundTasksStatusRpc);
  const target = { agentId, workspaceId };
  const identity = useQuery({
    queryKey: ["harness-status", agentId, workspaceId, host.id],
    queryFn: () => statusCall(target),
    refetchInterval: 5000,
    refetchOnReconnect: true,
  });
  const session = identity.data?.sessionId,
    epoch = identity.data?.runtimeEpoch;
  const ready = identity.data?.available === true && !!session && !!epoch && !identity.isError;
  const bound = {
    ...target,
    expectedSessionId: session!,
    expectedRuntimeEpoch: epoch!,
  };
  const jobs = useQuery({
    queryKey: ["harness-list", "jobs", agentId, workspaceId, session, epoch, host.id],
    enabled: ready,
    queryFn: () =>
      readJobs((cursor) => jobsCall({ ...bound, limit: 50, ...(cursor ? { cursor } : {}) })),
    refetchInterval: 5000,
    refetchOnReconnect: true,
  });
  const agents = useQuery({
    queryKey: ["harness-list", "subagents", agentId, workspaceId, session, epoch, host.id],
    enabled: ready && options.includeAgents !== false,
    queryFn: () =>
      readSubagents((cursor) =>
        agentsCall({
          ...bound,
          includeDescendants: true,
          limit: 50,
          ...(cursor ? { cursor } : {}),
        }),
      ),
    refetchInterval: 5000,
    refetchOnReconnect: true,
  });
  const foreground = useQuery({
    queryKey: ["foreground-tasks", host.id, agentId, workspaceId],
    queryFn: () => foregroundCall(target),
    refetchInterval: 2000,
    refetchOnReconnect: true,
    staleTime: 1000,
  });
  const foregroundRows =
    !foreground.isError && foreground.data?.available ? foreground.data.tasks : undefined;
  const foregroundIds = new Set(foregroundRows?.map((row) => row.taskId));
  const count = (
    rows: readonly { status: string; reaped?: boolean; needsAttention?: boolean }[] | undefined,
    agents = false,
  ) => {
    const active =
      rows?.filter((row) => (agents ? isActiveAgent(row) : isActiveWorkStatus(row.status))) ?? [];
    return {
      available: rows !== undefined,
      total: rows?.length ?? 0,
      active: active.length,
      waitingCount: active.filter((row) => row.status === "waiting").length,
      runningCount: active.filter((row) =>
        ["starting", "launching", "pending", "running"].includes(row.status),
      ).length,
      running: active.some((row) =>
        ["starting", "launching", "pending", "running"].includes(row.status),
      ),
      attention: active.some(
        (row) => row.needsAttention || /waiting|blocked|needs/.test(row.status),
      ),
    };
  };
  return {
    jobs: count(
      ready && !jobs.isError && jobs.data?.state === "available" ? jobs.data.items : undefined,
    ),
    foreground: count(foregroundRows),
    foregroundIds,
    hierarchyMessage: agents.data?.hierarchyMessage,
    agents: count(
      ready && !agents.isError && agents.data?.state === "available"
        ? [...groupSubagentAttempts(agents.data.items).values()]
            .map((attempts) => attempts[0])
            .filter((row) => row.kind !== "foreground" && !foregroundIds.has(row.taskId))
        : undefined,
      true,
    ),
  };
}
const workViewStateSchema = z.object({
  section: z.enum(["jobs", "agents", "worktrees", "goals"]).optional(),
  completed: z.boolean(),
  scroll: z.record(z.string(), z.number()),
  handled: z.number().int().nonnegative(),
});
const workTabStateSchema = z.object({ views: z.record(z.string(), workViewStateSchema) });
type WorkViewState = z.infer<typeof workViewStateSchema>;
type WorkTabState = z.infer<typeof workTabStateSchema>;
const defaultWorkViewState: WorkViewState = { completed: false, scroll: {}, handled: 0 };
const defaultWorkTabState: WorkTabState = { views: {} };
type CompletedView = { completed: boolean; toggleCompleted(): void };
function sameWorkViewState(left: WorkViewState, right: WorkViewState): boolean {
  const leftScroll = left.scroll;
  const rightScroll = right.scroll;
  return (
    left.section === right.section &&
    left.completed === right.completed &&
    left.handled === right.handled &&
    Object.keys(leftScroll).length === Object.keys(rightScroll).length &&
    Object.entries(leftScroll).every(([key, value]) => rightScroll[key] === value)
  );
}
function WorkOverview(
  props: PluginAgentPanelProps & {
    opened: number;
    openGoals(): void;
    sourceVersion: number;
    sourceTitle: string;
    resolveChildTitle: ChildTitleResolver;
    openConversation(target: AgentConversationTarget): Promise<void>;
    openWorkspace(id: string): void;
  },
) {
  const summary = useWorkSummary(props);
  const agents = useAgents({
    hosts: [props.host.id],
    where: (agent) => agent.workspaceId === props.workspaceId,
  });
  const sourceAgent = useAgent(props.agentId);
  const sourceIsInWorkspace = agents.some((agent) => agent.id === props.agentId);
  const sourceTitle = sourceIsInWorkspace
    ? sourceAgent?.title || props.sourceTitle
    : props.sourceTitle;
  const source = JSON.stringify([
    props.host.id,
    props.workspaceId,
    props.agentId,
    props.sourceVersion,
  ]);
  const [savedState, setState] = useTabState(props.tab, workTabStateSchema, defaultWorkTabState);
  const state = savedState.views[source] ?? defaultWorkViewState;
  const stateRef = useRef(savedState);
  stateRef.current = savedState;
  const updateState = (update: (current: WorkViewState) => WorkViewState) => {
    const current = stateRef.current.views[source] ?? defaultWorkViewState;
    const view = update(current);
    if (sameWorkViewState(current, view)) return;
    const next = { views: { ...stateRef.current.views, [source]: view } };
    stateRef.current = next;
    setState(next);
  };
  const section =
    state.section ??
    (summary.agents.active
      ? "agents"
      : summary.jobs.active || summary.foreground.active
        ? "jobs"
        : "goals");
  const colors = props.theme.colors;
  const completed = state.completed;
  // Opening Work shows live work, not the last section viewed.
  // Wait until the counts have loaded, then act once per press.
  const liveSection =
    summary.agents.runningCount + summary.agents.waitingCount > 0
      ? "agents"
      : summary.jobs.active + summary.foreground.active > 0
        ? "jobs"
        : undefined;
  const loaded = summary.agents.available && summary.jobs.available && summary.foreground.available;
  useEffect(() => {
    if (!loaded || props.opened === (stateRef.current.views[source]?.handled ?? 0)) return;
    updateState((current) => ({
      ...current,
      ...(liveSection && liveSection !== section ? { section: liveSection } : {}),
      handled: props.opened,
    }));
  });
  const completedView = {
    completed,
    toggleCompleted: () => updateState((current) => ({ ...current, completed: !completed })),
  };
  return (
    <View
      accessibilityLabel={`Work for ${sourceTitle}`}
      style={{ flex: 1, width: "100%", minWidth: 0, gap: 16, paddingTop: 4 }}
    >
      <WorkColumn>
        <TabStrip
          colors={colors}
          selected={section}
          narrow={props.layout.platform !== "web"}
          onSelect={(value) => updateState((current) => ({ ...current, section: value }))}
          tabs={[
            {
              id: "jobs" as const,
              label: "Jobs",
              icon: "SquareTerminal",
              count: liveCount(summary.jobs.active + summary.foreground.active),
            },
            {
              id: "agents" as const,
              label: "Agents",
              icon: "Bot",
              count: liveCount(summary.agents.runningCount + summary.agents.waitingCount),
            },
            { id: "worktrees" as const, label: "Worktrees", icon: "GitBranch" },
            { id: "goals" as const, label: "Goals", icon: "Target" },
          ]}
        />
      </WorkColumn>
      <WorkScroll
        key={section}
        scrollKey={section}
        offset={state.scroll[section] ?? 0}
        onScrollOffset={(scrollKey, offset) =>
          updateState((current) => ({
            ...current,
            scroll: { ...current.scroll, [scrollKey]: offset },
          }))
        }
      >
        <WorkColumn>
          {section === "jobs" ? (
            <JobsOverview {...props} {...completedView} />
          ) : section === "agents" ? (
            <AgentsOverview {...props} {...completedView} />
          ) : section === "worktrees" ? (
            <WorktreesSection {...props} onOpenWorkspace={props.openWorkspace} />
          ) : (
            <View style={{ gap: 12 }}>
              <NativeButton colors={colors} label="Open Goals screen" onPress={props.openGoals} />
              <WorkflowsSectionEmbed {...props} />
            </View>
          )}
        </WorkColumn>
      </WorkScroll>
    </View>
  );
}
/** Native panel bodies are bounded, not scroll containers. Keep the section bar
 * fixed and persist each section's offset in the native tab state. */
function WorkScroll({
  offset: savedOffset,
  onScrollOffset,
  scrollKey,
  children,
}: {
  offset: number;
  onScrollOffset(key: string, offset: number): void;
  scrollKey: string;
  children: ReactNode;
}) {
  const scroll = useRef<NativeScrollView | null>(null);
  const offset = useRef(savedOffset);
  const restoring = useRef(offset.current > 0);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const restore = () => {
    if (
      !restoring.current ||
      !viewportHeight.current ||
      contentHeight.current - viewportHeight.current < offset.current
    )
      return;
    scroll.current?.scrollTo({ y: offset.current, animated: false });
    restoring.current = false;
  };
  return (
    <ScrollView
      ref={scroll}
      style={{ flex: 1, minWidth: 0 }}
      contentOffset={{ x: 0, y: offset.current }}
      scrollEventThrottle={16}
      onLayout={(event) => {
        viewportHeight.current = event.nativeEvent.layout.height;
        restore();
      }}
      onContentSizeChange={(_width, height) => {
        contentHeight.current = height;
        restore();
      }}
      onTouchStart={() => {
        restoring.current = false;
      }}
      onScrollBeginDrag={() => {
        restoring.current = false;
      }}
      onScroll={(event) => {
        // Loading placeholders can clamp the initial offset to zero. Keep
        // the saved position until hydrated content can accommodate it.
        if (!restoring.current) {
          offset.current = event.nativeEvent.contentOffset.y;
          onScrollOffset(scrollKey, offset.current);
        }
      }}
    >
      {children}
    </ScrollView>
  );
}
function WorkflowsSectionEmbed(props: PluginAgentPanelProps) {
  return <WorkflowsSection {...props} />;
}

function JobsOverview(props: PluginAgentPanelProps & CompletedView) {
  const { completed } = props;
  const summary = useWorkSummary(props);
  const foreground = summary.foreground.active;
  const background = summary.jobs.active;
  const done = summary.foreground.total - foreground + summary.jobs.total - background;
  const available = summary.foreground.available && summary.jobs.available;
  return (
    <View style={{ width: "100%", gap: 16 }}>
      {foreground > 0 ? (
        <ForegroundTasksSection key="foreground-active" {...props} viewMode="active" />
      ) : null}
      {background > 0 ? (
        <HarnessPanel key="background-active" {...props} kind="jobs" viewMode="active" embedded />
      ) : null}
      {!foreground && !background ? (
        available ? (
          <WorkEmpty
            colors={props.theme.colors}
            icon="SquareTerminal"
            title="No jobs running"
            hint="Commands this chat runs in the background or hands to you show up here."
          />
        ) : (
          <Metadata colors={props.theme.colors}>Loading job status…</Metadata>
        )
      ) : null}
      {done > 0 ? (
        <View style={{ gap: 8 }}>
          <CompletedHeading
            colors={props.theme.colors}
            count={done}
            open={completed}
            onPress={props.toggleCompleted}
          />
          {completed && summary.foreground.total > foreground ? (
            <ForegroundTasksSection key="foreground-completed" {...props} viewMode="completed" />
          ) : null}
          {completed && summary.jobs.total > background ? (
            <HarnessPanel
              key="background-completed"
              {...props}
              kind="jobs"
              viewMode="completed"
              embedded
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function AgentsOverview(
  props: PluginAgentPanelProps &
    CompletedView & {
      resolveChildTitle: ChildTitleResolver;
      openConversation(target: AgentConversationTarget): Promise<void>;
    },
) {
  const { completed } = props;
  const summary = useWorkSummary(props);
  const active = summary.agents.active;
  const done = summary.agents.total - active;
  return (
    <View style={{ width: "100%", gap: 16 }}>
      {active > 0 ? (
        <HarnessPanel
          key="active"
          {...props}
          kind="subagents"
          viewMode="active"
          excludeTaskIds={summary.foregroundIds}
          openConversation={props.openConversation}
          embedded
        />
      ) : null}
      {!active ? (
        summary.agents.available ? (
          <WorkEmpty
            colors={props.theme.colors}
            icon="Bot"
            title="No agents running"
            hint="Workers and coordinators this chat starts show up here."
          />
        ) : (
          <Metadata colors={props.theme.colors}>Loading agent status…</Metadata>
        )
      ) : null}
      {done > 0 ? (
        <View style={{ gap: 8 }}>
          <CompletedHeading
            colors={props.theme.colors}
            count={done}
            open={completed}
            onPress={props.toggleCompleted}
          />
          {completed ? (
            <HarnessPanel
              key="completed"
              {...props}
              kind="subagents"
              viewMode="completed"
              excludeTaskIds={summary.foregroundIds}
              openConversation={props.openConversation}
              embedded
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** A tab count only for live work. Zero shows no badge. */
function liveCount(count: number): number | undefined {
  return count > 0 ? count : undefined;
}

/** How a finished job or agent ended, in one word. */
function outcomeLabel(status: string): string {
  return status === "completed" ? "Done" : statusPresentation(status).label;
}

function elapsed(start: string, end?: string | null) {
  const milliseconds = (end ? Date.parse(end) : Date.now()) - Date.parse(start);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const seconds = Math.floor(milliseconds / 1000);
  return seconds < 60
    ? `${seconds}s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}m`
      : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

function HarnessPanel({
  kind,
  agentId,
  workspaceId,
  theme,
  layout,
  navigation,
  host,
  embedded = false,
  viewMode = "all",
  excludeTaskIds,
  openConversation,
  resolveChildTitle,
}: Omit<PluginAgentPanelProps, "navigation"> & {
  navigation?: PluginAgentPanelProps["navigation"];
  kind: Kind;
  embedded?: boolean;
  viewMode?: "all" | "active" | "completed";
  excludeTaskIds?: ReadonlySet<string>;
  openConversation?: (target: AgentConversationTarget) => Promise<void>;
  resolveChildTitle?: ChildTitleResolver;
}) {
  const statusCall = useRpc(harnessStatusRpc);
  const jobsCall = useRpc(harnessJobsListRpc);
  const tasksCall = useRpc(harnessSubagentsListRpc);
  const outputCall = useRpc(harnessJobsOutputRpc);
  const reportCall = useRpc(harnessSubagentReportRpc);
  const [selected, select] = useState<Selection | null>(null);
  const opening = useRef(false),
    mounted = useRef(true);
  const [openingId, setOpeningId] = useState<string>();
  const [openError, setOpenError] = useState<string>();

  // Keep status centers in list coordinates: row heights change when titles wrap or reports expand.
  const treeContainer = useRef<View>(null);
  const treeRowRefs = useRef(new Map<string, View>());
  const measureTreeRows = () => {
    if (!treeContainer.current || kind !== "subagents") return;
    for (const [key, node] of treeRowRefs.current)
      node.measureLayout(
        treeContainer.current,
        (x, y) => recordPoint(setTreeLayouts, key, { x, y }),
        () => {},
      );
  };
  const [treeLayouts, setTreeLayouts] = useState<Record<string, TreeAnchor>>({});
  const [statusAnchors, setStatusAnchors] = useState<Record<string, TreeAnchor>>({});
  const recordPoint = (setter: typeof setTreeLayouts, key: string, point: TreeAnchor) =>
    setter((previous) =>
      previous[key]?.x === point.x && previous[key]?.y === point.y
        ? previous
        : { ...previous, [key]: point },
    );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const target = { agentId, workspaceId };
  const identity = useQuery({
    queryKey: ["harness-status", agentId, workspaceId, host.id],
    queryFn: () => statusCall(target),
    refetchInterval: 5000,
    refetchOnReconnect: true,
  });
  const session = identity.data?.sessionId;
  const epoch = identity.data?.runtimeEpoch;
  const ready = identity.data?.available === true && !!session && !!epoch && !identity.isError;
  const bound = {
    ...target,
    expectedSessionId: session!,
    expectedRuntimeEpoch: epoch!,
  };
  const list = useQuery({
    queryKey: ["harness-list", kind, agentId, workspaceId, session, epoch, host.id],
    enabled: ready,
    queryFn: () =>
      kind === "jobs"
        ? readJobs((cursor) => jobsCall({ ...bound, limit: 50, ...(cursor ? { cursor } : {}) }))
        : readSubagents((cursor) =>
            tasksCall({
              ...bound,
              includeDescendants: true,
              limit: 50,
              ...(cursor ? { cursor } : {}),
            }),
          ),

    refetchInterval: 5000,
    refetchOnReconnect: true,
  });
  const isActiveRow = (row: { status: string; reaped?: boolean }) =>
    kind === "subagents" ? isActiveAgent(row) : isActiveWorkStatus(row.status);
  const attemptGroups = groupSubagentAttempts(
    (list.data?.items ?? []).filter(
      (row): row is Extract<typeof row, { childId: string }> => "childId" in row,
    ),
  );
  const latestAttempt = selected ? attemptGroups.get(selected.id)?.[0] : undefined;
  const selectedId =
    selected &&
    selected.session === session &&
    selected.epoch === epoch &&
    (kind !== "subagents" || (!!latestAttempt && sameSelection(selected, latestAttempt))) &&
    (kind === "subagents" ||
      viewMode === "all" ||
      list.data?.items.some(
        (row) =>
          ("jobId" in row ? row.jobId : taskGroupKey(row)) === selected.id &&
          isActiveRow(row) === (viewMode === "active"),
      ))
      ? selected.id
      : undefined;
  const selectedAttempt = selectedId ? attemptGroups.get(selectedId)?.[0] : undefined;
  const detailBound = selectedAttempt?.source
    ? {
        agentId: selectedAttempt.source.agentId,
        workspaceId: selectedAttempt.source.workspaceId,
        expectedSessionId: selectedAttempt.source.sessionId,
        expectedRuntimeEpoch: selectedAttempt.source.runtimeEpoch,
      }
    : bound;
  const detail = useQuery({
    queryKey: ["harness-detail", kind, agentId, workspaceId, session, epoch, selectedId, host.id],
    enabled: ready && !!selectedId && !(kind === "subagents" && openConversation),
    queryFn: () =>
      kind === "jobs"
        ? outputCall({ ...bound, jobId: selectedId!, maxBytes: 24000 })
        : reportCall({
            ...detailBound,
            taskId: selectedAttempt?.taskId ?? selectedId!,
            maxBytes: 24000,
          }),
    refetchInterval: 5000,
    refetchOnReconnect: true,
  });
  const fg = theme.colors.foreground,
    muted = theme.colors.foregroundMuted,
    danger = theme.colors.statusDanger;
  const button = (
    label: string,
    onPress: () => void,
    disabled = false,
    brief = false,
    status?: string,
    presentation?: { title: string; detail: string; expanded?: boolean; opensChat: boolean },
    anchorKey?: string,
    action?: ReactNode,
  ) => (
    <NativeRow
      colors={theme.colors}
      onLeadingAnchor={
        anchorKey ? (point) => recordPoint(setStatusAnchors, anchorKey, point) : undefined
      }
      title={presentation?.title ?? label}
      accessibilityLabel={label}
      detail={presentation?.detail ?? (status ? statusPresentation(status).label : undefined)}
      detailTone={status && statusPresentation(status).tone === "danger" ? "danger" : undefined}
      expanded={presentation?.expanded}
      leading={
        status && viewMode === "completed" ? (
          statusPresentation(status).tone === "danger" ? (
            <OutcomeIcon colors={theme.colors} failed />
          ) : statusPresentation(status).tone === "success" ? (
            <OutcomeIcon colors={theme.colors} failed={false} />
          ) : (
            <View
              accessibilityLabel={statusPresentation(status).label}
              style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: muted }}
            />
          )
        ) : status ? (
          <View
            style={
              kind === "subagents"
                ? { width: 14, height: 14, alignItems: "center", justifyContent: "center" }
                : undefined
            }
          >
            {statusPresentation(status).tone === "active" ? (
              <View accessibilityLabel="Running">
                <WorkStatusRing attention={false} foreground={fg} platform={layout.platform} />
              </View>
            ) : (
              <View
                accessibilityLabel={
                  kind === "subagents" && status === "completed"
                    ? "Idle"
                    : statusPresentation(status).label
                }
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor:
                    statusPresentation(status).tone === "danger"
                      ? danger
                      : statusPresentation(status).tone === "muted"
                        ? muted
                        : theme.colors.statusSuccess,
                }}
              />
            )}
          </View>
        ) : undefined
      }
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {action}
          <Icon
            name={
              presentation?.opensChat
                ? "ChevronRight"
                : presentation?.expanded
                  ? "ChevronUp"
                  : "ChevronDown"
            }
            size={14}
            color={muted}
          />
        </View>
      }
      disabled={disabled}
      onPress={onPress}
      style={{ paddingVertical: 8, minHeight: 44 }}
    />
  );
  const primaryItems =
    kind === "subagents"
      ? [...attemptGroups.values()].map((attempts) => attempts[0])
      : (list.data?.items ?? []);
  const tree = orderTaskTree(
    [...attemptGroups.values()]
      .map((attempts) => attempts[0])
      .filter((row) => row.kind !== "foreground" && !excludeTaskIds?.has(row.taskId)),
  );
  const depths = new Map(tree.map(({ row, depth }) => [taskGroupKey(row), depth]));
  const retained = new Set<string>();
  const ancestors: string[] = [];
  for (const { row, depth } of tree) {
    ancestors.length = depth;
    ancestors[depth] = taskGroupKey(row);
    if (viewMode === "all" || isActiveRow(row) === (viewMode === "active"))
      for (const key of ancestors) retained.add(key);
  }
  const rows =
    ready && !list.isError && list.data?.state === "available"
      ? (kind === "subagents" ? tree.map((entry) => entry.row) : primaryItems).filter(
          (row) =>
            (kind !== "subagents" || !("kind" in row) || row.kind !== "foreground") &&
            (!("taskId" in row) || !excludeTaskIds?.has(row.taskId)) &&
            (kind === "subagents" && "taskId" in row
              ? retained.has(taskGroupKey(row))
              : viewMode === "all" || isActiveRow(row) === (viewMode === "active")),
        )
      : [];
  type WorkerRow = Extract<(typeof rows)[number], { childId: string }>;
  const selectedWorker =
    kind === "subagents" && openConversation
      ? rows.find(
          (row): row is WorkerRow =>
            "childId" in row && taskGroupKey(row) === selectedId && sameSelection(selected, row),
        )
      : undefined;
  const workerTitle = (row: ChildTitleRow) =>
    resolveChildTitle?.(row) ?? nativeChildTitle(row, () => undefined);
  const conversationTarget = (row: WorkerRow): AgentConversationTarget => ({
    hostId: host.id,
    agentId: row.source?.agentId ?? agentId,
    workspaceId: row.source?.workspaceId ?? workspaceId,
    sessionId: row.source?.sessionId ?? session!,
    runtimeEpoch: row.source?.runtimeEpoch ?? epoch!,
    taskId: row.taskId,
    childId: row.childId,
    groupId: row.groupId,
    attempt: row.attempt,
    runtimeId: row.runtimeId,
    title: workerTitle(row),
    launching: isLaunching(row),
  });
  const openWorker = (row: WorkerRow) => {
    if (!openConversation || opening.current) return;
    opening.current = true;
    setOpeningId(row.childId);
    setOpenError(undefined);
    void openConversation(conversationTarget(row))
      .catch((error) => {
        if (mounted.current)
          setOpenError(
            error instanceof Error
              ? error.message.slice(0, 300)
              : "Could not open the conversation.",
          );
      })
      .finally(() => {
        opening.current = false;
        if (mounted.current) setOpeningId(undefined);
      });
  };
  const item =
    ready && !detail.isError && detail.data?.state === "available" ? detail.data.item : undefined;
  const taskLink = item && "paseoAgentId" in item ? item.paseoAgentId : undefined;
  const selectedDetail =
    selectedId && ready ? (
      <View
        style={{
          gap: 8,
          padding: 10,
          paddingTop: 0,
          ...(kind === "subagents" &&
          viewMode !== "completed" &&
          selectedAttempt &&
          rows.some((row) => "childId" in row && row.parentKey === treeAttemptKey(selectedAttempt))
            ? { paddingLeft: 30 }
            : {}),
        }}
      >
        {selectedWorker ? (
          <>
            {selectedWorker.title !== workerTitle(selectedWorker) ? (
              <Metadata colors={theme.colors}>Task: {selectedWorker.title}</Metadata>
            ) : null}
            {selectedWorker.checks?.length ? (
              <>
                <HarnessChecks
                  open
                  title="Completion conditions"
                  colors={theme.colors}
                  checks={subagentChecks(selectedWorker.checks)}
                />
                <Text style={{ color: fg, fontWeight: "500", fontSize: 14 }}>Transcript</Text>
              </>
            ) : null}
            <WorkerConversation
              key={JSON.stringify([
                session,
                epoch,
                selectedWorker.childId,
                selectedWorker.attempt,
                selectedWorker.runtimeId,
              ])}
              target={conversationTarget(selectedWorker)}
              epoch={conversationTarget(selectedWorker).runtimeEpoch}
              colors={theme.colors}
            />
          </>
        ) : (
          <>
            {detail.isPending ? <Text style={{ color: muted }}>Loading selected item…</Text> : null}
            {detail.isError ? (
              <Text style={{ color: danger }}>
                Selected item unavailable. Retrying automatically.
              </Text>
            ) : null}
            {!detail.isPending && !detail.isError && !item ? (
              <Text style={{ color: muted }}>
                {detail.data?.message ?? "No retained output or report is available."}
              </Text>
            ) : null}
            {item ? (
              <>
                {item.truncated ? <Text style={{ color: muted }}>Output truncated</Text> : null}
                <OutputWell
                  colors={theme.colors}
                  text={item.text || "No output or answer recorded yet."}
                  platform={layout.platform}
                  maxHeight={320}
                  monospace={kind === "jobs"}
                />
              </>
            ) : null}
          </>
        )}
        {selectedWorker && openConversation && viewMode !== "completed" ? (
          <NativeButton
            colors={theme.colors}
            label="Open chat"
            disabled={!!openingId || isLaunching(selectedWorker)}
            onPress={() => openWorker(selectedWorker)}
            style={{ alignSelf: "flex-start", paddingVertical: 4, paddingHorizontal: 10 }}
          />
        ) : taskLink && navigation?.openAgent ? (
          <NativeButton
            colors={theme.colors}
            label="Open chat"
            onPress={() => navigation.openAgent({ agentId: taskLink, serverId: host.id })}
            style={{ alignSelf: "flex-start", paddingVertical: 4, paddingHorizontal: 10 }}
          />
        ) : null}
        {selectedWorker && (attemptGroups.get(taskGroupKey(selectedWorker))?.length ?? 0) > 1 ? (
          <AttemptHistory
            key={JSON.stringify([session, epoch, attemptIdentity(selectedWorker)])}
            rows={attemptGroups.get(taskGroupKey(selectedWorker))!.slice(1)}
            target={conversationTarget}
            colors={theme.colors}
            platform={layout.platform}
          />
        ) : null}
      </View>
    ) : null;
  const connectorRows =
    kind === "subagents" && viewMode !== "completed"
      ? rows
          .filter((row): row is WorkerRow => "childId" in row)
          .map((row) => ({ key: treeAttemptKey(row), parentKey: row.parentKey }))
      : [];
  const connectorAnchors = new Map(
    connectorRows.flatMap(({ key }) => {
      const layout = treeLayouts[key],
        anchor = statusAnchors[key];
      const row = rows.find((row) => "childId" in row && treeAttemptKey(row) === key);
      return layout && anchor
        ? [
            [
              key,
              {
                x: layout.x + anchor.x,
                y: layout.y + anchor.y,
                radius:
                  row && ["starting", "launching", "pending", "running"].includes(row.status)
                    ? 7
                    : 4,
              },
            ] as const,
          ]
        : [];
    }),
  );
  const connectors = treeConnectors(connectorRows, connectorAnchors);
  const content = (
    <View style={{ padding: embedded ? 0 : 12, gap: 8 }}>
      {!embedded || (kind === "jobs" && viewMode !== "completed") ? (
        <Text
          accessibilityRole="header"
          style={{ color: muted, fontSize: 12, lineHeight: 18, paddingHorizontal: 4 }}
        >
          {kind === "jobs" ? "Background" : "Subagents"}
        </Text>
      ) : null}
      {identity.isPending ? (
        <Text style={{ color: muted }}>Connecting to this Pi session…</Text>
      ) : null}
      {identity.isError ? (
        <Text style={{ color: danger }}>Session status unavailable. Retrying automatically.</Text>
      ) : null}
      {!identity.isPending && !identity.isError && !ready ? (
        <Text style={{ color: muted }}>
          {identity.data?.reason ??
            "Read-only harness data unavailable. The Pi extensions and bridge may need reloading."}
        </Text>
      ) : null}
      {ready && list.isPending ? <Text style={{ color: muted }}>Loading…</Text> : null}
      {ready && list.isError ? (
        <Text style={{ color: danger }}>This view is unavailable. Retrying automatically.</Text>
      ) : null}
      {ready && (list.data?.state !== "available" || (kind === "jobs" && list.data?.message)) ? (
        <Text style={{ color: muted }}>{list.data?.message}</Text>
      ) : null}
      {ready && !list.isError && list.data?.state === "available" && !rows.length ? (
        <Text style={{ color: muted }}>
          No{" "}
          {kind === "jobs"
            ? "background jobs"
            : viewMode === "completed"
              ? "reaped agents"
              : "retained agents"}{" "}
          in this session.
        </Text>
      ) : null}
      {rows.length ? (
        <View
          ref={treeContainer}
          onLayout={kind === "subagents" ? measureTreeRows : undefined}
          style={{
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            overflow: "hidden",
          }}
        >
          {[...rows]
            .sort(
              (a, b) =>
                Number("fromSubagent" in a && a.fromSubagent === true) -
                Number("fromSubagent" in b && b.fromSubagent === true),
            )
            .map((row, index, ordered) => {
              const id = "jobId" in row ? row.jobId : taskGroupKey(row);
              const title = "jobId" in row ? row.name || row.jobId : workerTitle(row);
              const state =
                row.status === "completed" && viewMode === "completed"
                  ? "jobId" in row
                    ? "Succeeded"
                    : "Completed"
                  : kind === "subagents" && viewMode === "active" && row.status === "completed"
                    ? "Idle"
                    : statusPresentation(row.status).label;
              const finishedAt = "jobId" in row ? row.updatedAt : row.lastUpdated;
              const metadata =
                viewMode === "completed"
                  ? [outcomeLabel(row.status), timeAgo(finishedAt)].filter(Boolean).join(" · ")
                  : "jobId" in row
                    ? [
                        state,
                        elapsed(
                          row.createdAt,
                          ["starting", "running"].includes(row.status) ? null : row.updatedAt,
                        ),
                        row.observationOnly ? "Observation only" : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : [state, row.needsAttention ? "Needs attention" : ""]
                        .filter(Boolean)
                        .join(" · ");
              const label =
                "jobId" in row
                  ? `${row.name ?? row.jobId}${viewMode === "active" || row.status === "completed" ? "" : ` · ${statusPresentation(row.status).label}`} · ${elapsed(row.createdAt, ["starting", "running"].includes(row.status) ? null : row.updatedAt)}${row.observationOnly ? " · observation only" : ""}`
                  : `${title} · ${metadata}`;
              const opensChat = false;
              return (
                <Fragment key={"childId" in row ? treeAttemptKey(row) : id}>
                  {"fromSubagent" in row &&
                  row.fromSubagent === true &&
                  (index === 0 ||
                    !(
                      "fromSubagent" in ordered[index - 1] &&
                      ordered[index - 1].fromSubagent === true
                    )) ? (
                    <Text
                      accessibilityRole="header"
                      style={{
                        color: muted,
                        fontSize: 12,
                        lineHeight: 18,
                        paddingHorizontal: 4,
                        paddingTop: 8,
                      }}
                    >
                      From subagents
                    </Text>
                  ) : null}
                  <View
                    ref={
                      kind === "subagents" && "childId" in row
                        ? (node) => {
                            const key = treeAttemptKey(row);
                            if (node) treeRowRefs.current.set(key, node);
                            else treeRowRefs.current.delete(key);
                          }
                        : undefined
                    }
                    onLayout={
                      kind === "subagents" && "childId" in row
                        ? (event) => {
                            const { x, y } = event.nativeEvent.layout;
                            recordPoint(setTreeLayouts, treeAttemptKey(row), { x, y });
                            measureTreeRows();
                          }
                        : undefined
                    }
                    accessibilityLabel={
                      "childId" in row
                        ? `Agent hierarchy level ${(depths.get(id) ?? 0) + 1}`
                        : undefined
                    }
                    style={{
                      ...("childId" in row ? { marginLeft: (depths.get(id) ?? 0) * 16 } : {}),
                      ...(index > 0 &&
                      !(
                        "fromSubagent" in row &&
                        row.fromSubagent === true &&
                        !(
                          "fromSubagent" in ordered[index - 1] &&
                          ordered[index - 1].fromSubagent === true
                        )
                      )
                        ? { borderTopWidth: 1, borderTopColor: theme.colors.border }
                        : {}),
                    }}
                  >
                    {button(
                      label,
                      () => {
                        if (opensChat && "childId" in row) openWorker(row);
                        else
                          select(
                            selectedId === id
                              ? null
                              : {
                                  id,
                                  session: session!,
                                  epoch: epoch!,
                                  ...("childId" in row ? attemptSelection(row) : {}),
                                },
                          );
                      },
                      !!openingId,
                      viewMode !== "completed",
                      row.status,
                      {
                        title,
                        detail: metadata,
                        opensChat,
                        expanded: opensChat ? undefined : selectedId === id,
                      },
                      kind === "subagents" && "childId" in row ? treeAttemptKey(row) : undefined,
                      canOpenTerminals &&
                        "terminalId" in row &&
                        row.terminalId &&
                        viewMode !== "completed" ? (
                        <JobOpenButton
                          hostId={host.id}
                          terminalId={row.terminalId}
                          colors={theme.colors}
                          onError={(message) => setOpenError(message)}
                        />
                      ) : undefined,
                    )}
                    {selectedId === id ? selectedDetail : null}
                  </View>
                </Fragment>
              );
            })}
          {connectors.length ? (
            <View
              testID="work-tree-connectors"
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
            >
              {connectors.map((line, index) => (
                <View
                  key={index}
                  style={{
                    position: "absolute",
                    left: line.x,
                    top: line.y,
                    width: line.width,
                    height: line.height,
                    backgroundColor: theme.colors.border,
                  }}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      {openingId ? <Text style={{ color: muted }}>Opening conversation…</Text> : null}
      {openError ? (
        <Text accessibilityRole="alert" style={{ color: danger }}>
          {openError}
        </Text>
      ) : null}
    </View>
  );
  return embedded ? content : <ScrollView style={{ flex: 1 }}>{content}</ScrollView>;
}

function AttemptHistory<
  T extends {
    taskId: string;
    childId: string;
    attempt: number;
    runtimeId: string | null;
    status: string;
  },
>({
  rows,
  target,
  colors,
  platform,
}: {
  rows: T[];
  target: (row: T) => AgentConversationTarget;
  colors: PluginWorkspacePanelProps["theme"]["colors"];
  platform: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string>();
  const row = rows.find((item) => attemptIdentity(item) === selected);
  return (
    <View style={{ paddingLeft: 16 }}>
      <NativeRow
        colors={colors}
        title={`Previous attempts (${rows.length})`}
        expanded={expanded}
        onPress={() => setExpanded(!expanded)}
        trailing={
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            size={14}
            color={colors.foregroundMuted}
          />
        }
      />
      {expanded
        ? rows.map((item) => (
            <NativeRow
              key={attemptIdentity(item)}
              colors={colors}
              title={`Attempt ${item.attempt}`}
              detail={statusPresentation(item.status).label}
              detailTone={statusPresentation(item.status).tone === "danger" ? "danger" : undefined}
              expanded={selected === attemptIdentity(item)}
              onPress={() =>
                setSelected(selected === attemptIdentity(item) ? undefined : attemptIdentity(item))
              }
            />
          ))
        : null}
      {expanded && row ? (
        <WorkerConversation
          key={attemptIdentity(row)}
          target={target(row)}
          epoch={target(row).runtimeEpoch}
          colors={colors}
        />
      ) : null}
    </View>
  );
}

import { useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { ScrollView, TextInput, Icon } from "@getpaseo/plugin/client/react-native";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import { Metadata, NativeButton, type PresentationColors } from "./presentation";
import { goalShortTitle } from "./goal-title";
import { timeAgo } from "./work-layout";
import { useGoalText } from "./goal-language";
import { goalWaitDate } from "./goal-history";
import { GoalsGraphEdge } from "./goals-graph-edge";
import type { GoalGraphNode } from "./goal-dependency-graph";
import type { GoalOwner } from "./host-goals-model";
import { GoalExecutionControl, type DelegatedGoal } from "./delegated-goals";
import {
  goalLanes,
  goalRepoName,
  goalLane,
  goalWaits,
  goalDescendants,
  projectGoals,
  layoutGoalGraph,
  goalGraphPath,
  graphNodeWidth,
  type GoalLane,
} from "./goals-overview-model";

export type GoalsOverviewProps = {
  entries: DelegatedGoal[];
  colors: PresentationColors;
  compact: boolean;
  workerCounts?: Record<string, number>;
  owners?: readonly GoalOwner[];
  ownerOf?: ReadonlyMap<string, GoalOwner>;
  goalState?: (goal: DelegatedGoal) => { locked: boolean; executionAvailable: boolean };
  locked: boolean;
  executionAvailable: boolean;
  post(fields: Record<string, unknown>): Promise<unknown>;
  renderDetail(id: string, close: () => void, relationships: ReactNode): ReactNode;
};
const labels: Record<GoalLane, string> = {
  running: "Running",
  queued: "Queued",
  paused: "Paused",
  done: "Done",
};
const blue = "#79adff",
  teal = "#55c4c6";
export function GoalsOverview({
  entries,
  colors,
  compact,
  workerCounts = {},
  owners = [],
  ownerOf,
  goalState,
  locked,
  executionAvailable,
  post,
  renderDetail,
}: GoalsOverviewProps) {
  const { locale } = useGoalText();
  const [selected, select] = useState<string>();
  const [graphDetail, setGraphDetail] = useState(false);
  const [graphHeights, setGraphHeights] = useState<Record<string, number>>({});
  const overviewScroll = useRef<NativeScrollView | null>(null);
  const overviewContent = useRef<View | null>(null);
  const graphRefs = useRef(new Map<string, View>());
  const [mode, setMode] = useState<"board" | "graph">("board");
  const [repo, setRepo] = useState<string>();
  const [owner, setOwner] = useState<string>();
  const [search, setSearch] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [lane, setLane] = useState<GoalLane>("running");
  const [focusedLane, setFocusedLane] = useState(false);
  const [width, setWidth] = useState(0);
  const phone = compact || (width > 0 && width < 760);
  const changeMode = (next: "board" | "graph") => {
    setMode(next);
    if (phone) {
      select(undefined);
      setGraphDetail(false);
    }
  };
  const focusGraphGoal = (id: string) => {
    select(id);
    setGraphDetail(!graph.nodes.some((node) => node.id === id));
    const node = graphRefs.current.get(id);
    if (node && overviewContent.current)
      node.measureLayout(
        overviewContent.current,
        (_x, y) => overviewScroll.current?.scrollTo({ y, animated: false }),
        () => {},
      );
  };
  const recordGraphHeight = (id: string, height: number) => {
    if (height > 0)
      setGraphHeights((previous) =>
        previous[id] === height ? previous : { ...previous, [id]: height },
      );
  };
  const projection = projectGoals(entries, {
    repo,
    owner,
    ownerOf: (goal) => ownerOf?.get(goal.id)?.id,
    search,
    showDone: showDone || (phone && lane === "done"),
  });
  const byGoal = new Map(entries.map((goal) => [goal.id, goal]));
  const visible = (phone ? [lane] : goalLanes).flatMap((key) => projection.lanes[key]);
  const nested = new Set(
    visible.flatMap((goal) => goalDescendants(goal.subGoals).map((child) => child.id)),
  );
  const title = (text: string, size = 14) => (
    <Text style={{ color: colors.foreground, fontSize: size, fontWeight: "600" }}>{text}</Text>
  );
  const repoLabel = (repos: string[]) => (
    <Text accessibilityLabel={repos.join(" · ")}>{repos.map(goalRepoName).join(" · ")}</Text>
  );
  const chip = (
    label: string,
    active: boolean,
    press: () => void,
    testID?: string,
    accessibilityLabel?: string,
  ) => (
    <Pressable
      key={testID ?? label}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={press}
      style={{
        minHeight: 36,
        maxWidth: "100%",
        paddingHorizontal: 12,
        justifyContent: "center",
        borderWidth: 1,
        borderColor: active ? colors.foregroundMuted : colors.border,
        backgroundColor: active ? colors.surface2 : undefined,
        borderRadius: 18,
      }}
    >
      <Text
        numberOfLines={1}
        style={{ color: active ? colors.foreground : colors.foregroundMuted, fontSize: 13 }}
      >
        {label}
      </Text>
    </Pressable>
  );
  const ownerChip = (goal: DelegatedGoal) => {
    const source = ownerOf?.get(goal.id);
    return source ? (
      <Pressable
        testID={`goal-owner-${goal.id}`}
        accessibilityRole="button"
        accessibilityLabel={`Filter owner ${source.title}`}
        onPress={() => setOwner(source.id)}
        style={{
          alignSelf: "flex-start",
          maxWidth: "100%",
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 6,
          backgroundColor: colors.surface2,
        }}
      >
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {source.title}
        </Text>
      </Pressable>
    ) : null;
  };
  const ownerFilters = owners.length ? (
    <ScrollView
      style={{ maxHeight: 96, flexGrow: 0 }}
      contentContainerStyle={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
    >
      {chip("All owners", !owner, () => setOwner(undefined), "goal-filter-all-owners")}
      {owners.map((source) =>
        chip(
          source.title,
          owner === source.id,
          () => setOwner(source.id),
          `goal-filter-owner-${source.id}`,
        ),
      )}
    </ScrollView>
  ) : null;
  const related = (goal: Pick<DelegatedGoal, "id" | "management" | "parent">) => {
    const blocks = entries.filter((other) => other.management?.depends?.includes(goal.id));
    const after = goal.management?.depends ?? [];
    return (
      <View style={{ gap: 8 }}>
        {(
          [
            ["Parent", goal.parent ? [goal.parent] : []],
            ["Blocks", blocks.map((other) => other.id)],
            [phone ? "After" : "Depends on", after],
          ] as const
        ).map(([label, ids]) =>
          ids.length ? (
            <View key={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Metadata colors={colors}>{label}</Metadata>
              {ids.map((id) => (
                <Pressable
                  key={id}
                  testID={`goal-related-${id}`}
                  accessibilityRole="button"
                  onPress={() =>
                    phone && mode === "graph" && !graphDetail ? focusGraphGoal(id) : select(id)
                  }
                  style={{ minHeight: 36, justifyContent: "center", maxWidth: "100%" }}
                >
                  <Text numberOfLines={2} style={{ color: blue, fontSize: 13 }}>
                    {goalShortTitle(byGoal.get(id)?.text ?? `Unknown Goal · ${id}`)} ›
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null,
        )}
      </View>
    );
  };
  const subGoalRows = (subGoals: NonNullable<DelegatedGoal["subGoals"]>): ReactNode => (
    <View style={{ gap: 8, paddingLeft: 12, borderLeftWidth: 1, borderColor: colors.border }}>
      {subGoals.map((child) => (
        <View key={child.id} testID={`goal-subgoal-${child.id}`} style={{ gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Select subGoal ${goalShortTitle(child.objective)}`}
            disabled={!byGoal.has(child.id)}
            onPress={() => select(child.id)}
            style={{ minHeight: 36, gap: 4 }}
          >
            {title(goalShortTitle(child.objective), 13)}
            <Text
              style={{
                color: child.status === "blocked" ? colors.statusDanger : colors.foregroundMuted,
                fontSize: 12,
              }}
            >
              {child.status.replaceAll("_", " ")} · {child.completedTasks}/{child.taskCount} tasks
              {child.waiting ? ` · ${child.waiting}` : ""}
            </Text>
          </Pressable>
          {child.subGoals?.length ? subGoalRows(child.subGoals) : null}
        </View>
      ))}
    </View>
  );
  const card = (goal: DelegatedGoal, graph = false) => {
    const descendants = goalDescendants(goal.subGoals);
    const completed = descendants.filter((child) => child.status === "complete").length;
    const completedTasks = descendants.reduce((total, child) => total + child.completedTasks, 0);
    const taskCount = descendants.reduce((total, child) => total + child.taskCount, 0);
    const bucket = goalLane(goal),
      wait = goalWaits(goal, entries, Date.now());
    const controls = goalState?.(goal) ?? { locked, executionAvailable };
    const activity = [
      ...(bucket === "done"
        ? (goal.story?.timeline ?? []).filter(
            (event) => event.kind === "completed" || event.kind === "cleared",
          )
        : (goal.story?.activity ?? [])),
    ].sort((a, b) => b.at - a.at)[0];
    const tasks =
      bucket === "done"
        ? goal.tasks.map((task) =>
            task.status === "completed" ? task : { ...task, status: "pending" as const },
          )
        : goal.tasks;
    const done = tasks.filter((task) => task.status === "completed").length;
    const tint =
      goal.status === "cleared"
        ? colors.foregroundMuted
        : goal.status === "blocked"
          ? colors.statusDanger
          : goal.status === "usage_limited" || goal.status === "budget_limited"
            ? colors.statusWarning
            : bucket === "running"
              ? blue
              : bucket === "queued"
                ? teal
                : bucket === "done"
                  ? colors.statusSuccess
                  : colors.foregroundMuted;
    return (
      <View
        key={goal.id}
        testID={`goal-card-${goal.id}`}
        style={{
          padding: 14,
          gap: 8,
          minWidth: 0,
          borderWidth: 1,
          borderColor:
            selected === goal.id || (graph && selected && path.has(goal.id)) ? blue : colors.border,
          borderRadius: 11,
          backgroundColor: colors.surface1,
          opacity:
            graph &&
            bucket !== "done" &&
            (wait.after.length > 0 ||
              wait.until !== undefined ||
              ["blocked", "usage_limited", "budget_limited"].includes(goal.status))
              ? 0.6
              : 1,
        }}
      >
        <Pressable
          accessibilityRole="button"
          testID={`goal-select-${goal.id}`}
          accessibilityLabel={`Select Goal ${goalShortTitle(goal.text)}`}
          onPress={() => {
            select(goal.id);
            if (phone && graph) setGraphDetail(true);
          }}
          style={{ gap: 9 }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon
              name={
                goal.status === "cleared"
                  ? "X"
                  : goal.status === "blocked"
                    ? "Ban"
                    : goal.status === "usage_limited" || goal.status === "budget_limited"
                      ? "CircleAlert"
                      : bucket === "running"
                        ? "CircleDot"
                        : bucket === "queued"
                          ? "Clock"
                          : bucket === "done"
                            ? "Check"
                            : "Pause"
              }
              size={15}
              color={tint}
            />
            <Text
              numberOfLines={2}
              style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: "600" }}
            >
              {goalShortTitle(goal.text)}
            </Text>
            {goal.management?.priority ? (
              <Text
                style={{
                  color:
                    goal.management.priority === "H" ? colors.statusDanger : colors.foregroundMuted,
                  backgroundColor: colors.surface2,
                  paddingHorizontal: 5,
                  borderRadius: 4,
                  fontSize: 12,
                }}
              >
                {goal.management.priority}
              </Text>
            ) : null}
            {!graph && !phone && goal.management?.repos?.length ? (
              <Metadata colors={colors}>{repoLabel(goal.management.repos)}</Metadata>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <View
              testID={`goal-task-strip-${goal.id}`}
              accessibilityLabel={`${done} of ${goal.tasks.length} tasks complete`}
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 3, maxWidth: "100%" }}
            >
              {tasks.map((task) => (
                <View
                  key={task.id}
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: 5,
                    backgroundColor:
                      task.status === "completed"
                        ? colors.statusSuccess
                        : task.status === "in_progress"
                          ? blue
                          : task.status === "blocked"
                            ? colors.statusDanger
                            : colors.border,
                  }}
                />
              ))}
            </View>
            <Metadata colors={colors}>
              {done}/{goal.tasks.length}
              {graph ? "" : " tasks"}
            </Metadata>
            {!graph ? (
              <Text numberOfLines={2} style={{ color: tint, fontSize: 12, flexShrink: 1 }}>
                {bucket === "done"
                  ? goal.status === "cleared"
                    ? "Cleared"
                    : "Complete"
                  : wait.after.length
                    ? `Starts after ${wait.after.map((id) => goalShortTitle(byGoal.get(id)?.text ?? `unknown Goal ${id}`)).join(", ")}`
                    : wait.until
                      ? `Waits until ${goalWaitDate(wait.until, Date.now(), locale)}`
                      : bucket === "paused" && goal.status === "paused"
                        ? goal.waiting || "Ready · not running"
                        : goal.waiting || activity?.text || goal.status.replaceAll("_", " ")}
              </Text>
            ) : null}
            {!graph && activity ? (
              <Metadata colors={colors}>{timeAgo(new Date(activity.at).toISOString())}</Metadata>
            ) : null}
          </View>
          {!graph && (goal.piAuto || goal.child || goal.prs?.length) ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {goal.prs?.map((pr) => (
                <Text
                  key={pr.ref}
                  style={{
                    color:
                      pr.ci === "green"
                        ? colors.statusSuccess
                        : pr.ci === "failed"
                          ? colors.statusDanger
                          : blue,
                    fontSize: 12,
                    backgroundColor: colors.surface2,
                    paddingHorizontal: 6,
                    paddingVertical: 3,
                    borderRadius: 4,
                  }}
                >
                  PR {pr.ref} · {pr.state} · CI {pr.ci ?? "unknown"}
                </Text>
              ))}
              {goal.prs?.find((pr) => pr.branch)?.branch ? (
                <Metadata colors={colors}>{goal.prs.find((pr) => pr.branch)!.branch}</Metadata>
              ) : null}
              <Metadata colors={colors}>
                {goal.child
                  ? `Coordinator + ${workerCounts[goal.id] === undefined ? "workers unknown" : `${workerCounts[goal.id]} ${workerCounts[goal.id] === 1 ? "worker" : "workers"}`}`
                  : "No coordinator"}
              </Metadata>
              {goal.piAuto ? <Metadata colors={colors}>{goal.piAuto.summary}</Metadata> : null}
            </View>
          ) : null}
        </Pressable>
        {descendants.length ? (
          <View
            testID={`goal-rollup-${goal.id}`}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: descendants.length, now: completed }}
            accessibilityLabel={`${completed} of ${descendants.length} subGoals complete; ${completedTasks} of ${taskCount} descendant tasks complete`}
          >
            <Metadata colors={colors}>
              {completed}/{descendants.length} subGoals complete · {completedTasks}/{taskCount}{" "}
              descendant tasks
            </Metadata>
          </View>
        ) : null}
        {!graph && goal.subGoals?.length ? subGoalRows(goal.subGoals) : null}
        {ownerChip(goal)}
        {graph ? (
          <Text numberOfLines={1} style={{ color: tint, fontSize: 11 }}>
            {bucket === "paused" || goal.status === "cleared"
              ? goal.status.replaceAll("_", " ")
              : bucket}
            {wait.after.length
              ? " · waiting on prerequisites"
              : wait.until
                ? " · scheduled"
                : goal.waiting
                  ? ` · ${goal.waiting}`
                  : ""}
          </Text>
        ) : null}
        {!graph && bucket === "paused" && !wait.after.length && wait.until === undefined ? (
          <GoalExecutionControl
            goal={goal}
            colors={colors}
            disabled={controls.locked}
            executionAvailable={controls.executionAvailable}
            onAction={(action) => {
              select(goal.id);
              setGraphDetail(true);
              void post({
                operation: "start",
                action: `goals.${action}`,
                expectedGoalId: goal.id,
                expectedEntryRevision: goal.revision,
              });
            }}
          />
        ) : null}
        {phone ? related(goal) : null}
      </View>
    );
  };
  const graphNode = (node: GoalGraphNode) => (
    <>
      {node.goal ? (
        card(node.goal, true)
      ) : (
        <View
          style={{
            padding: 14,
            gap: 8,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: selected === node.id ? blue : colors.statusWarning,
            borderRadius: 10,
          }}
        >
          <Pressable
            testID={`goal-select-${node.id}`}
            accessibilityRole="button"
            onPress={() => {
              select(node.id);
              if (phone) setGraphDetail(true);
            }}
          >
            <Text style={{ color: colors.statusWarning }}>Unknown dependency</Text>
            <Metadata colors={colors}>{node.id}</Metadata>
          </Pressable>
          {phone ? related({ id: node.id }) : null}
        </View>
      )}
      {node.cyclic ? (
        <Text style={{ color: colors.statusWarning, fontSize: 11 }}>
          Dependency cycle or waiting on a cycle
        </Text>
      ) : null}
    </>
  );
  const selectedGoal = selected ? byGoal.get(selected) : undefined;
  const detail = selected ? (
    <View
      style={{
        flex: phone ? 1 : undefined,
        width: phone ? undefined : 370,
        padding: 18,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: phone ? 0 : 12,
        backgroundColor: colors.surface1,
        gap: 16,
      }}
    >
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 16 }}>
        {selectedGoal ? (
          <>
            {ownerChip(selectedGoal)}
            {renderDetail(selected!, () => select(undefined), related(selectedGoal))}
          </>
        ) : (
          <>
            <NativeButton colors={colors} label="Back to Goals" onPress={() => select(undefined)} />
            <Metadata colors={colors}>Unknown Goal · {selected}</Metadata>
          </>
        )}
      </ScrollView>
    </View>
  ) : null;
  if (phone && selected && (mode === "board" || graphDetail)) return detail;
  const counts = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Text style={{ color: colors.statusWarning, fontSize: 13 }}>
        {projection.needs.length} need you
      </Text>
      {goalLanes.map((key) => (
        <Text
          key={key}
          style={{
            color:
              key === "running"
                ? blue
                : key === "queued"
                  ? teal
                  : key === "done"
                    ? colors.statusSuccess
                    : colors.foregroundMuted,
            fontSize: 13,
          }}
        >
          · {projection.counts[key]} {key}
        </Text>
      ))}
    </View>
  );
  const graphVisible = goalLanes.flatMap((key) => projection.lanes[key]);
  const graph = layoutGoalGraph(entries, mode === "graph" ? graphVisible : [], graphHeights);
  const path = goalGraphPath(graph.edges, selected);
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ flex: 1, minWidth: 0, gap: 16, padding: phone ? 12 : 24 }}
    >
      {!phone ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          {title("Goals", 24)}
          {!phone ? counts : null}
          <View style={{ flexDirection: "row", marginLeft: "auto", gap: 4 }}>
            {chip("Board", mode === "board", () => changeMode("board"), "goal-view-board")}
            {chip(
              phone ? "Dependency graph" : "Graph",
              mode === "graph",
              () => changeMode("graph"),
              "goal-view-graph",
            )}
          </View>
        </View>
      ) : focusedLane || mode === "graph" ? (
        <View style={{ flexDirection: "row", gap: 6 }}>
          {chip(`Needs you · ${projection.needs.length}`, false, () => {
            setFocusedLane(false);
            changeMode("board");
          })}
          {chip("Board", mode === "board", () => changeMode("board"), "goal-view-board")}
          {chip("Graph", mode === "graph", () => changeMode("graph"), "goal-view-graph")}
        </View>
      ) : null}
      {!phone ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {chip("All repos", !repo, () => setRepo(undefined))}
          {projection.repos.map((value) =>
            chip(
              goalRepoName(value),
              repo === value,
              () => setRepo(value),
              `goal-filter-repo-${value}`,
              value,
            ),
          )}
          {chip("Show done", showDone, () => setShowDone(!showDone))}
          <TextInput
            accessibilityLabel="Search loaded Goal titles"
            placeholder="Search Goals"
            placeholderTextColor={colors.foregroundMuted}
            value={search}
            onChangeText={setSearch}
            style={{
              color: colors.foreground,
              marginLeft: "auto",
              borderWidth: 1,
              borderColor: colors.border,
              borderRadius: 8,
              padding: 9,
              minWidth: 210,
            }}
          />
        </View>
      ) : null}
      {!phone || focusedLane || mode === "graph" ? ownerFilters : null}
      <ScrollView
        ref={overviewScroll}
        style={{ flex: 1, minWidth: 0 }}
        contentContainerStyle={{ flexGrow: 1 }}
      >
        <View ref={overviewContent} testID="goal-overview-content" style={{ gap: 16, flexGrow: 1 }}>
          {projection.needs.length && (!phone || (!focusedLane && mode === "board")) ? (
            <View testID="goals-needs-you" style={{ gap: 10 }}>
              {title(`⊙ Needs you · ${projection.needs.length}`)}
              <View
                style={{
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 12,
                  overflow: "hidden",
                }}
              >
                {projection.needs.map((need, index) => (
                  <View
                    key={`${need.goal.id}/${need.kind}/${index}`}
                    style={{
                      backgroundColor: colors.surface1,
                      padding: 14,
                      borderTopWidth: index ? 1 : 0,
                      borderColor: colors.border,
                      flexDirection: phone ? "column" : "row",
                      alignItems: phone ? "stretch" : "center",
                      gap: 12,
                    }}
                  >
                    <Text
                      style={{
                        color: need.kind === "merge" ? colors.statusSuccess : colors.statusWarning,
                        fontSize: 13,
                        minWidth: 90,
                      }}
                    >
                      {need.kind === "question"
                        ? "? Question"
                        : need.kind === "merge"
                          ? "PR"
                          : "⊙ Decision"}
                    </Text>
                    <View style={{ flex: 1, gap: 4 }}>
                      {title(
                        need.kind === "question"
                          ? (need.question.request.questions[0]?.prompt ?? "Question")
                          : need.kind === "merge"
                            ? `${need.pr.ref} · Open · CI green`
                            : need.goal.waiting || need.goal.status.replaceAll("_", " "),
                      )}
                      <Metadata colors={colors}>
                        {goalShortTitle(need.goal.text)}
                        {need.goal.management?.repos?.length ? (
                          <> · {repoLabel(need.goal.management.repos)}</>
                        ) : null}
                      </Metadata>
                      {ownerChip(need.goal)}
                    </View>
                    {need.kind === "merge" ? (
                      <ExternalLink href={need.pr.url}>
                        <Text style={{ color: blue, padding: 10 }}>Review</Text>
                      </ExternalLink>
                    ) : (
                      <NativeButton
                        colors={colors}
                        label={need.kind === "question" ? "Answer" : "Review"}
                        primary={need.kind === "question"}
                        style={{ alignSelf: phone ? "flex-end" : undefined }}
                        onPress={() => select(need.goal.id)}
                      />
                    )}
                  </View>
                ))}
              </View>
            </View>
          ) : null}
          {phone && mode === "board" ? (
            <View style={{ gap: 12 }}>
              {!focusedLane && mode === "board" ? (
                <>
                  {counts}
                  {ownerFilters}
                  {chip("Dependency graph", false, () => changeMode("graph"), "goal-view-graph")}
                  <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>
                    {chip("All repos", !repo, () => setRepo(undefined))}
                    {projection.repos.map((value) =>
                      chip(
                        goalRepoName(value),
                        repo === value,
                        () => setRepo(value),
                        `goal-filter-repo-${value}`,
                        value,
                      ),
                    )}
                  </ScrollView>
                  <TextInput
                    accessibilityLabel="Search loaded Goal titles"
                    placeholder="Search Goals"
                    placeholderTextColor={colors.foregroundMuted}
                    value={search}
                    onChangeText={setSearch}
                    style={{
                      color: colors.foreground,
                      padding: 10,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 8,
                    }}
                  />
                </>
              ) : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                {goalLanes.map((key) =>
                  chip(
                    `${labels[key]} ${projection.counts[key]}`,
                    lane === key,
                    () => {
                      setLane(key);
                      setFocusedLane(true);
                      changeMode("board");
                    },
                    `goal-lane-${key}`,
                  ),
                )}
              </View>
            </View>
          ) : null}
          <View style={{ flex: 1, flexDirection: "row", gap: 16, minHeight: 500 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 14 }}>
              {mode === "board" ? (
                (phone ? [lane] : goalLanes).map((key) =>
                  key === "done" && !showDone && !phone ? null : (
                    <View key={key} style={{ gap: 8 }}>
                      <Metadata colors={colors}>
                        {labels[key].toUpperCase()} ·{" "}
                        {key === "done" ? projection.doneTotal : projection.lanes[key].length}
                      </Metadata>
                      {projection.lanes[key]
                        .filter((goal) => !goal.parent || !nested.has(goal.id))
                        .map((goal) => card(goal))}
                      {!projection.lanes[key].length ? (
                        <Metadata colors={colors}>No Goals in this lane</Metadata>
                      ) : null}
                      {key === "done" && projection.doneTotal > projection.lanes.done.length ? (
                        <Metadata colors={colors}>
                          Showing the most recent {projection.lanes.done.length} of{" "}
                          {projection.doneTotal} loaded finished Goals
                        </Metadata>
                      ) : null}
                    </View>
                  ),
                )
              ) : phone ? (
                <View testID="goal-graph-list" style={{ gap: 12 }}>
                  <Metadata colors={colors}>
                    A → B means A must finish before B can run · prerequisites first
                  </Metadata>
                  {graph.nodes.map((node) => (
                    <View
                      key={node.id}
                      testID={`goal-graph-node-${node.id}`}
                      ref={(view) => {
                        if (view) graphRefs.current.set(node.id, view);
                        else graphRefs.current.delete(node.id);
                      }}
                    >
                      {graphNode(node)}
                    </View>
                  ))}
                </View>
              ) : (
                <View
                  style={{
                    backgroundColor: colors.surface0,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 12,
                    overflow: "hidden",
                  }}
                >
                  <Metadata colors={colors} style={{ padding: 14 }}>
                    A → B means A must finish before B can run · dimmed = waiting on prerequisites
                  </Metadata>
                  <ScrollView
                    horizontal
                    contentContainerStyle={{ minWidth: "100%", justifyContent: "center" }}
                  >
                    <View
                      testID="goal-graph-canvas"
                      style={{ width: graph.width, height: graph.height, overflow: "hidden" }}
                    >
                      {graph.edges.map((edge) => {
                        const highlighted = path.has(edge.from) && path.has(edge.to);
                        return (
                          <GoalsGraphEdge
                            key={`${edge.from}/${edge.to}`}
                            edge={edge}
                            highlighted={highlighted}
                            color={highlighted ? blue : colors.foregroundMuted}
                          />
                        );
                      })}
                      {graph.nodes.map((node) => (
                        <View
                          key={node.id}
                          testID={`goal-graph-node-${node.id}`}
                          onLayout={(event) =>
                            recordGraphHeight(node.id, event.nativeEvent.layout.height)
                          }
                          style={{
                            position: "absolute",
                            left: node.x,
                            top: node.y,
                            width: graphNodeWidth,
                          }}
                        >
                          {graphNode(node)}
                        </View>
                      ))}
                    </View>
                  </ScrollView>
                </View>
              )}
            </View>
            {!phone ? detail : null}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

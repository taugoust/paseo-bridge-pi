import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { harnessStatusRpc } from "../shared/harness-readonly";
import { observabilitySnapshotRpc } from "../shared/observability";
import { duration } from "../shared/activity-display";
import { Metadata, type PresentationColors } from "./presentation";

export function GoalStats({
  colors,
  tokens,
  turn,
  context,
}: {
  colors: PresentationColors;
  tokens?: number;
  turn?: number;
  context?: number;
}) {
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      {[
        ["Last coordinator turn", turn === undefined ? "Unknown" : duration(turn)],
        [
          "Context · last prompt",
          context === undefined ? "Unknown" : `${context.toLocaleString()} tokens`,
        ],
        ["Goal tokens", tokens === undefined ? "Unknown" : tokens.toLocaleString()],
      ].map(([label, value]) => (
        <View
          key={label}
          style={{
            flex: 1,
            backgroundColor: colors.surface2,
            padding: 10,
            borderRadius: 8,
            gap: 6,
          }}
        >
          <Metadata colors={colors}>{label}</Metadata>
          <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}>{value}</Text>
        </View>
      ))}
    </View>
  );
}
/** Demand-only reads from an already verified coordinator, never its boss's usage.
 * The available cache metric is last-request prompt tokens, not a context percentage. */
export function GoalCoordinatorStats({
  colors,
  tokens,
  hostId,
  target,
}: {
  colors: PresentationColors;
  tokens?: number;
  hostId: string;
  target: { agentId: string; workspaceId: string };
}) {
  const status = useRpc(harnessStatusRpc),
    observe = useRpc(observabilitySnapshotRpc);
  const identity = useQuery({
    queryKey: ["harness-status", target.agentId, target.workspaceId, hostId],
    queryFn: () => status(target),
    refetchInterval: 5000,
  });
  const binding = !identity.isError && identity.data?.available ? identity.data : undefined;
  const sessionId = binding?.sessionId,
    runtimeEpoch = binding?.runtimeEpoch;
  const enabled = !!sessionId && !!runtimeEpoch;
  const stamp = useQuery({
    queryKey: [
      "pi-goal-stats",
      hostId,
      target.agentId,
      target.workspaceId,
      sessionId,
      runtimeEpoch,
      "stamp",
    ],
    enabled,
    queryFn: () =>
      observe({
        ...target,
        expectedSessionId: sessionId!,
        expectedRuntimeEpoch: runtimeEpoch!,
        feature: "stamp",
      }),
    refetchInterval: 5000,
  });
  const cache = useQuery({
    queryKey: [
      "pi-goal-stats",
      hostId,
      target.agentId,
      target.workspaceId,
      sessionId,
      runtimeEpoch,
      "cache",
    ],
    enabled,
    queryFn: () =>
      observe({
        ...target,
        expectedSessionId: sessionId!,
        expectedRuntimeEpoch: runtimeEpoch!,
        feature: "cache",
      }),
    refetchInterval: 5000,
  });
  const records =
    enabled &&
    !stamp.isError &&
    stamp.data?.feature === "stamp" &&
    stamp.data.sessionId === sessionId
      ? stamp.data.data.records
      : [];
  const reply = records
    .filter((record) => record.role === "assistant" && record.completedAt !== undefined)
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  const prompt =
    enabled &&
    !cache.isError &&
    cache.data?.feature === "cache" &&
    cache.data.sessionId === sessionId
      ? cache.data.data.latest?.promptTokens
      : undefined;
  return (
    <GoalStats colors={colors} tokens={tokens} turn={reply?.timeSinceUserMs} context={prompt} />
  );
}

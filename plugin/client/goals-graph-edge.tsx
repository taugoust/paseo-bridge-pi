import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { GoalGraphEdge } from "./goal-dependency-graph";

/** The SDK renders inline SVG on both web and native; no app-private SVG import. */
export function GoalsGraphEdge({
  edge,
  color,
  highlighted,
}: {
  edge: GoalGraphEdge;
  color: string;
  highlighted: boolean;
}) {
  const points = edge.curves.flatMap((curve) => [
    curve.start,
    curve.control1,
    curve.control2,
    curve.end,
  ]);
  const left = Math.min(...points.map((point) => point.x)) - 8;
  const top = Math.min(...points.map((point) => point.y)) - 8;
  const side =
    Math.max(...points.map((point) => point.x - left), ...points.map((point) => point.y - top)) + 8;
  const point = (p: { x: number; y: number }) =>
    `${(p.x - left).toFixed(2)} ${(p.y - top).toFixed(2)}`;
  const path = `M ${point(edge.start)} ${edge.curves.map((curve) => `C ${point(curve.control1)} ${point(curve.control2)} ${point(curve.end)}`).join(" ")}`;
  const end = { x: edge.end.x - left, y: edge.end.y - top };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}"><path d="${path}" fill="none" stroke="currentColor" stroke-width="${highlighted ? 2.2 : 1.5}"/><path d="M ${end.x - 4} ${end.y - 7} L ${end.x} ${end.y} L ${end.x + 4} ${end.y - 7} Z" fill="currentColor"/></svg>`;
  return (
    <View
      testID={`goal-edge-${edge.from}-${edge.to}`}
      pointerEvents="none"
      style={{ position: "absolute", left, top, width: side, height: side }}
    >
      <Icon icon={{ svg }} size={side} color={color} />
    </View>
  );
}

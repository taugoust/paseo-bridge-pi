import type { DelegatedGoal } from "./delegated-goals";

export type GraphPoint = { x: number; y: number };
export type GoalCurve = {
  start: GraphPoint;
  control1: GraphPoint;
  control2: GraphPoint;
  end: GraphPoint;
};
export type GoalGraphNode = {
  id: string;
  goal?: DelegatedGoal;
  layer: number;
  x: number;
  y: number;
  height: number;
  cyclic: boolean;
};
export type GoalGraphEdge = {
  from: string;
  to: string;
  start: GraphPoint;
  end: GraphPoint;
  curves: GoalCurve[];
};
export const graphNodeWidth = 250;
const defaultHeight = 90,
  columnGap = 40,
  layerGap = 110,
  padding = 24;
const middle = (a: GraphPoint, b: GraphPoint): GraphPoint => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});
const curvePoints = (curve: GoalCurve) => [curve.start, curve.control1, curve.control2, curve.end];

/** Subdivide control hulls, not just endpoint lines: a skipped-layer curve may hit a card. */
export function curveIntersectsNode(curve: GoalCurve, node: GoalGraphNode, clearance = 8): boolean {
  const left = node.x - clearance,
    right = node.x + graphNodeWidth + clearance;
  const top = node.y - clearance,
    bottom = node.y + node.height + clearance;
  function intersects(c: GoalCurve, depth: number): boolean {
    const points = curvePoints(c);
    const minX = Math.min(...points.map((p) => p.x)),
      maxX = Math.max(...points.map((p) => p.x));
    const minY = Math.min(...points.map((p) => p.y)),
      maxY = Math.max(...points.map((p) => p.y));
    if (maxX < left || minX > right || maxY < top || minY > bottom) return false;
    if (depth === 12 || Math.max(maxX - minX, maxY - minY) < 1) return true;
    const a = middle(c.start, c.control1),
      b = middle(c.control1, c.control2),
      d = middle(c.control2, c.end);
    const e = middle(a, b),
      f = middle(b, d),
      m = middle(e, f);
    return (
      intersects({ start: c.start, control1: a, control2: e, end: m }, depth + 1) ||
      intersects({ start: m, control1: f, control2: d, end: c.end }, depth + 1)
    );
  }
  return intersects(curve, 0);
}
function bend(start: GraphPoint, end: GraphPoint): GoalCurve {
  const half = (end.y - start.y) / 2;
  return {
    start,
    control1: { x: start.x, y: start.y + half },
    control2: { x: end.x, y: end.y - half },
    end,
  };
}

/** Only inter-Goal management.depends, including done ancestors and explicit unknown IDs.
 * Nodes are returned in layer/barycentre order, also used by the narrow-width linked list. */
export function layoutGoalGraph(
  entries: readonly DelegatedGoal[],
  visible: readonly DelegatedGoal[],
  heights: Readonly<Record<string, number>> = {},
) {
  const all = new Map(entries.map((goal) => [goal.id, goal]));
  const included = new Set<string>();
  function include(id: string) {
    if (included.has(id)) return;
    included.add(id);
    for (const dep of all.get(id)?.management?.depends ?? []) include(dep);
  }
  visible.forEach((goal) => include(goal.id));
  const edges = [...included].flatMap((to) =>
    [...new Set(all.get(to)?.management?.depends ?? [])].map((from) => ({ from, to })),
  );
  const remaining = new Map([...included].map((id) => [id, 0]));
  const children = new Map<string, string[]>(),
    parents = new Map<string, string[]>();
  for (const edge of edges) {
    remaining.set(edge.to, remaining.get(edge.to)! + 1);
    children.set(edge.from, [...(children.get(edge.from) ?? []), edge.to]);
    parents.set(edge.to, [...(parents.get(edge.to) ?? []), edge.from]);
  }
  const ready = [...included].filter((id) => remaining.get(id) === 0);
  const depth = new Map<string, number>(),
    layers = new Map<string, number>();
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const id = ready[cursor],
      layer = depth.get(id) ?? 0;
    layers.set(id, layer);
    for (const child of children.get(id) ?? []) {
      depth.set(child, Math.max(depth.get(child) ?? 0, layer + 1));
      remaining.set(child, remaining.get(child)! - 1);
      if (remaining.get(child) === 0) ready.push(child);
    }
  }
  const pending = new Set([...included].filter((id) => !layers.has(id)));
  const cycleLayer = Math.max(-1, ...layers.values()) + 1;
  pending.forEach((id) => layers.set(id, cycleLayer));
  const rows: string[][] = [];
  for (const id of included) (rows[layers.get(id)!] ??= []).push(id);
  const rowWidth = (count: number) => count * graphNodeWidth + Math.max(0, count - 1) * columnGap;
  const width = Math.max(graphNodeWidth, ...rows.map((row) => rowWidth(row.length))) + padding * 2;
  const xOf = (count: number, index: number) =>
    (width - rowWidth(count)) / 2 + index * (graphNodeWidth + columnGap);
  const positions = new Map<string, number>();
  for (const row of rows) {
    const barycentre = (id: string) => {
      const known = (parents.get(id) ?? []).flatMap((parent) =>
        positions.has(parent) ? [positions.get(parent)!] : [],
      );
      return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : width / 2;
    };
    row.sort((a, b) => barycentre(a) - barycentre(b));
    row.forEach((id, index) => positions.set(id, xOf(row.length, index) + graphNodeWidth / 2));
  }
  const nodes: GoalGraphNode[] = [];
  let y = padding;
  rows.forEach((row, layer) => {
    row.forEach((id, index) =>
      nodes.push({
        id,
        goal: all.get(id),
        layer,
        cyclic: pending.has(id),
        x: xOf(row.length, index),
        y,
        height: heights[id] ?? defaultHeight,
      }),
    );
    y += Math.max(...row.map((id) => heights[id] ?? defaultHeight)) + layerGap;
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const sourcePorts = new Map<string, number>(),
    targetPorts = new Map<string, number>();
  const key = (from: string, to: string) => `${from}/${to}`;
  // Small distinct ports around each card's centre; never a shared source/target bus.
  for (const node of nodes) {
    const order = (ids: string[]) =>
      ids.sort(
        (a, b) =>
          byId.get(a)!.x - byId.get(b)!.x ||
          byId.get(a)!.layer - byId.get(b)!.layer ||
          a.localeCompare(b),
      );
    const offset = (index: number, count: number) =>
      (index - (count - 1) / 2) * Math.min(10, 48 / Math.max(1, count - 1));
    const outgoing = order([...(children.get(node.id) ?? [])]);
    outgoing.forEach((to, i) => sourcePorts.set(key(node.id, to), offset(i, outgoing.length)));
    const incoming = order([...(parents.get(node.id) ?? [])]);
    incoming.forEach((from, i) => targetPorts.set(key(from, node.id), offset(i, incoming.length)));
  }
  const rowBottom = (layer: number) =>
    Math.max(...nodes.filter((node) => node.layer === layer).map((node) => node.y + node.height));
  const rowTop = (layer: number) => nodes.find((node) => node.layer === layer)!.y;
  const routed: GoalGraphEdge[] = edges.map(({ from, to }, index) => {
    const a = byId.get(from)!,
      b = byId.get(to)!;
    const start = {
      x: a.x + graphNodeWidth / 2 + sourcePorts.get(key(from, to))!,
      y: a.y + a.height,
    };
    const end = { x: b.x + graphNodeWidth / 2 + targetPorts.get(key(from, to))!, y: b.y };
    const obstacles = nodes.filter((node) => node.id !== from && node.id !== to);
    const clear = (curves: GoalCurve[]) =>
      curves.every((curve) => obstacles.every((node) => !curveIntersectsNode(curve, node)));
    let curves = [bend(start, end)];
    if (b.layer <= a.layer || !clear(curves)) {
      const bottom = rowBottom(a.layer),
        top = rowTop(b.layer);
      const firstBand = b.layer > a.layer ? (bottom + rowTop(a.layer + 1)) / 2 : bottom + 55;
      const lastBand = b.layer > a.layer ? (rowBottom(b.layer - 1) + top) / 2 : top - 55;
      const exit = { x: start.x, y: bottom + 12 },
        enter = { x: end.x, y: top - 12 };
      const channel = 14 + ((index + 1) / (edges.length + 1)) * 8;
      const candidates = [
        ...new Set(nodes.flatMap((node) => [node.x - channel, node.x + graphNodeWidth + channel])),
      ].sort(
        (x, other) =>
          Math.abs(x - start.x) +
            Math.abs(x - end.x) -
            (Math.abs(other - start.x) + Math.abs(other - end.x)) || x - other,
      );
      for (const x of candidates) {
        const first = { x, y: firstBand },
          last = { x, y: lastBand };
        const candidate = [
          bend(start, exit),
          bend(exit, first),
          bend(first, last),
          bend(last, enter),
          bend(enter, end),
        ];
        if (clear(candidate)) {
          curves = candidate;
          break;
        }
      }
    }
    return { from, to, start, end, curves };
  });
  const points = routed.flatMap((edge) => edge.curves.flatMap(curvePoints));
  const minX = Math.min(0, ...points.map((point) => point.x - 8));
  const minY = Math.min(0, ...points.map((point) => point.y - 8));
  const shift = (point: GraphPoint) => ({ x: point.x - minX, y: point.y - minY });
  return {
    nodes: nodes.map((node) => ({ ...node, x: node.x - minX, y: node.y - minY })),
    edges: routed.map((edge) => ({
      ...edge,
      start: shift(edge.start),
      end: shift(edge.end),
      curves: edge.curves.map((curve) => ({
        start: shift(curve.start),
        control1: shift(curve.control1),
        control2: shift(curve.control2),
        end: shift(curve.end),
      })),
    })),
    width: Math.ceil(Math.max(width, ...points.map((point) => point.x + padding)) - minX),
    height: Math.ceil(
      Math.max(
        padding * 2,
        ...nodes.map((node) => node.y + node.height + padding),
        ...points.map((point) => point.y + padding),
      ) - minY,
    ),
  };
}
export function goalGraphPath(
  edges: readonly Pick<GoalGraphEdge, "from" | "to">[],
  selected?: string,
) {
  const ids = new Set(selected ? [selected] : []);
  function walk(id: string, upstream: boolean, visited: Set<string>) {
    if (visited.has(id)) return;
    visited.add(id);
    ids.add(id);
    for (const edge of edges)
      if ((upstream ? edge.to : edge.from) === id)
        walk(upstream ? edge.from : edge.to, upstream, visited);
  }
  if (selected) {
    walk(selected, true, new Set());
    walk(selected, false, new Set());
  }
  return ids;
}

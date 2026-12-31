import { performance } from "node:perf_hooks";
import {
  correlateChildRoutes,
  resolveExactChildRuntime,
} from "../shared/existing-child-identity.ts";
import { taskGroupKey, treeAttemptKey, type TaskSource } from "../shared/subagent-tree.ts";
import { validateHarnessReadOnlyDescriptor } from "./harness-readonly-transport.ts";

export class ReadBudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadBudgetExceededError";
  }
}
export class ReadBudget {
  private readonly deadline: number;
  private requests = 0;
  private readonly maxRequests: number;
  constructor(ms = 1200, maxRequests = 12) {
    this.deadline = performance.now() + ms;
    this.maxRequests = maxRequests;
  }
  remaining() {
    return this.requests > this.maxRequests
      ? 0
      : Math.max(0, Math.floor(this.deadline - performance.now()));
  }
  check() {
    if (!this.remaining()) throw new ReadBudgetExceededError("Hierarchy read budget exhausted");
  }
  async run<T>(operation: () => Promise<T>, request = false): Promise<T> {
    const remaining = this.remaining();
    if (!remaining || (request && ++this.requests > this.maxRequests))
      throw new ReadBudgetExceededError("Hierarchy read budget exhausted");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new ReadBudgetExceededError("Hierarchy read deadline exceeded")),
            remaining,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
export const hierarchyDisclosure =
  "Descendants of exited or unverifiable agents are unavailable. Historical ancestry is not inferred.";
export async function readDescendants(
  page: any,
  source: TaskSource,
  initialRecords: any[],
  dependencies: {
    descriptor: (agentId: string) => Promise<unknown>;
    read: (source: TaskSource, cursor: string | undefined, budget: ReadBudget) => Promise<any>;
    verify: (source: TaskSource, budget: ReadBudget) => Promise<void>;
    records: (budget: ReadBudget, exposed: any[]) => Promise<any[]>;
    token: (pid: number) => string | null;
  },
  budget = new ReadBudget(),
) {
  // Completeness is bridge evidence, never a producer-supplied claim. Every
  // attempt starts unknown until its own descendants and final ownership verify.
  const direct = page.items.map(({ source: _source, parentKey: _parent, ...row }: any) => ({
    ...row,
    source,
    subtreePartial: true,
  }));
  const items = [...direct],
    visited = new Set([source.agentId]);
  const edges: { row: any; owner: TaskSource; child: TaskSource }[] = [];
  let partial = page.stale === true,
    exhausted = false;
  const unavailable = () => {
    partial = true;
  };
  // Siblings are read in parallel, so a level costs its slowest read, not the sum of them.
  // Each subtree is collected apart and appended in row order, keeping preorder storage.
  let planned = items.length;
  async function visit(rows: any[], owner: TaskSource, depth: number): Promise<any[]> {
    const latest = new Map<string, any>();
    for (const row of rows)
      if (!latest.has(taskGroupKey(row)) || row.attempt > latest.get(taskGroupKey(row)).attempt)
        latest.set(taskGroupKey(row), row);
    const reads: Promise<any[]>[] = [];
    for (const row of latest.values()) {
      if (depth >= 8 || edges.length >= 12 || planned >= 200) {
        unavailable();
        break;
      }
      if (row.stale === true || !row.runtimeId) {
        unavailable();
        continue;
      }
      const route = resolveExactChildRuntime(
        owner.sessionId,
        row,
        initialRecords,
        dependencies.token,
      );
      if (!route.available || !route.agentId || !route.workspaceId || visited.has(route.agentId)) {
        unavailable();
        continue;
      }
      visited.add(route.agentId);
      reads.push(subtree(row, owner, route.agentId, route.workspaceId, depth));
    }
    return (await Promise.all(reads)).flat();
  }
  async function subtree(
    row: any,
    owner: TaskSource,
    agentId: string,
    workspaceId: string,
    depth: number,
  ): Promise<any[]> {
    try {
      const descriptor = await budget.run(() => dependencies.descriptor(agentId));
      if (!validateHarnessReadOnlyDescriptor(descriptor, agentId)) {
        unavailable();
        return [];
      }
      const child: TaskSource = {
        agentId,
        workspaceId,
        sessionId: descriptor.sessionId,
        runtimeEpoch: descriptor.runtimeEpoch,
      };
      const childRows: any[] = [],
        cursors = new Set<string>();
      let cursor: string | undefined;
      for (let p = 0; ; p++) {
        const next = await budget.run(() => dependencies.read(child, cursor, budget), true);
        if (
          next?.state !== "available" ||
          next.stale === true ||
          next.sessionId !== child.sessionId ||
          !Array.isArray(next.items) ||
          next.items.length > 50
        )
          throw new Error("Unavailable descendant inventory");
        childRows.push(...next.items);
        if (childRows.length + planned > 200) throw new Error("Hierarchy row limit");
        if (!next.nextCursor) break;
        cursor = next.nextCursor;
        if (typeof cursor !== "string" || cursors.has(cursor) || p >= 3)
          throw new Error("Hierarchy pagination limit");
        cursors.add(cursor);
      }
      // The edge belongs to the launching attempt, never to producer-supplied metadata.
      const projected = childRows.map((childRow) => ({
        ...childRow,
        paseoAgentId: undefined,
        paseoWorkspaceId: undefined,
        source: child,
        parentKey: treeAttemptKey(row),
        subtreePartial: true,
      }));
      // Parallel siblings reserve rows when their read lands, so the cap still holds.
      if (planned + projected.length > 200) throw new Error("Hierarchy row limit");
      planned += projected.length;
      edges.push({ row, owner, child });
      const nested = await visit(projected, child, depth + 1);
      row.subtreePartial = projected.some((childRow) => childRow.subtreePartial);
      // Each projected row is followed by its own descendants.
      const below = new Map<string, any[]>();
      for (const item of nested) {
        const list = below.get(item.parentKey) ?? [];
        list.push(item);
        below.set(item.parentKey, list);
      }
      const ordered: any[] = [];
      const place = (item: any) => {
        ordered.push(item);
        for (const childItem of below.get(treeAttemptKey(item)) ?? []) place(childItem);
      };
      for (const item of projected) place(item);
      return ordered;
    } catch {
      unavailable();
      if (!budget.remaining()) exhausted = true;
      return [];
    }
  }
  if (!partial) items.push(...(await visit(direct, source, 0)));
  // Reopen only records relevant to exposed rows from the shared snapshot,
  // revalidating every edge and public route hint after traversal. Scale its
  // budget to the number of edges, with a cap; a timeout is uncertainty, not
  // evidence that ownership changed, so preserve the already-built subtree as
  // partial. Actual route/epoch mismatches still invalidate the affected edge.
  const validation = new ReadBudget(Math.min(5000, 300 * (edges.length + 1)), 0);
  try {
    const records = await validation.run(() => dependencies.records(validation, items));
    const invalidSources = new Set<string>();
    for (const edge of edges) {
      const route = resolveExactChildRuntime(
        edge.owner.sessionId,
        edge.row,
        records,
        dependencies.token,
      );
      try {
        if (
          !route.available ||
          route.agentId !== edge.child.agentId ||
          route.workspaceId !== edge.child.workspaceId
        )
          throw new Error("Stale ownership");
        await validation.run(() => dependencies.verify(edge.child, validation));
      } catch (error) {
        edge.row.subtreePartial = true;
        unavailable();
        if (!(error instanceof ReadBudgetExceededError)) invalidSources.add(edge.child.agentId);
      }
    }
    let retained = items.filter((item) => !invalidSources.has(item.source.agentId));
    for (let depth = 0; depth <= 8; depth++) {
      const keys = new Set(retained.map(treeAttemptKey));
      retained = retained.filter((item) => !item.parentKey || keys.has(item.parentKey));
    }
    // A failed after-read check invalidates that edge and its ancestors, not
    // unrelated sibling coordinators. Preorder storage permits bottom-up flow.
    const byKey = new Map(retained.map((row) => [treeAttemptKey(row), row]));
    for (const row of [...retained].reverse())
      if (row.subtreePartial && row.parentKey) {
        const parent = byKey.get(row.parentKey);
        if (parent) parent.subtreePartial = true;
      }
    // Public route hints also come from the final trusted snapshot.
    const result: any[] = [];
    for (let i = 0; i < retained.length; i += 50)
      for (const item of retained.slice(i, i + 50))
        result.push(
          ...correlateChildRoutes(
            { items: [item] },
            item.source.sessionId,
            records,
            dependencies.token,
          ).items,
        );
    return {
      ...page,
      items: result,
      hierarchyPartial: partial || exhausted,
      hierarchyMessage:
        partial || exhausted
          ? "Some descendant inventories are unavailable (stale evidence or read limits). " +
            hierarchyDisclosure
          : undefined,
    };
  } catch {
    return {
      ...page,
      items: direct.map(({ paseoAgentId: _agent, paseoWorkspaceId: _workspace, ...row }: any) => ({
        ...row,
        subtreePartial: true,
      })),
      hierarchyPartial: true,
      hierarchyMessage:
        "Descendant verification exceeded its read budget. Showing direct agents only. " +
        hierarchyDisclosure,
    };
  }
}

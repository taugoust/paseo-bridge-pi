const nativeStatus = {
  pending: "running",
  launching: "running",
  running: "running",
  waiting: "running",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  skipped: "cancelled",
  lost: "lost",
  unknown: "lost",
} as const;
type HarnessStatus = keyof typeof nativeStatus;
type NativeStatus = (typeof nativeStatus)[HarnessStatus];

type Task = {
  taskId: string;
  childId: string;
  runtimeId: string | null;
  attempt: number;
  status: HarnessStatus;
  title: string;
};

const HARNESS_SUBAGENTS_PREFIX = "PI_HARNESS_SUBAGENTS_V2:";

export type NativeBinding = {
  taskId: string;
  childId: string;
  attempt: number;
  runtimeId: string | null;
  status: NativeStatus;
  agent: string;
  sessionFile?: string;
};

export function serializeNativeBindings(bindings: NativeBinding[]): string {
  return `${HARNESS_SUBAGENTS_PREFIX}${JSON.stringify({ version: 2, bindings })}`;
}

export function batchNativeBindings(bindings: NativeBinding[]): NativeBinding[][] {
  const batches: NativeBinding[][] = [];
  for (const binding of bindings) {
    const batch = batches.at(-1);
    if (
      !batch ||
      batch.length === 128 ||
      Buffer.byteLength(JSON.stringify({ version: 2, bindings: [...batch, binding] })) > 48 * 1024
    )
      batches.push([binding]);
    else batch.push(binding);
  }
  return batches;
}

export class NativeSubagentDelivery {
  private readonly sent = new Map<string, string>();

  reset(): void {
    this.sent.clear();
  }

  changed(bindings: NativeBinding[]): NativeBinding[] {
    return bindings.filter((binding) => this.sent.get(binding.taskId) !== JSON.stringify(binding));
  }

  markSent(bindings: NativeBinding[]): void {
    for (const binding of bindings) this.sent.set(binding.taskId, JSON.stringify(binding));
  }
}

export async function canonicalNativeBindings(
  rows: Task[],
  resolve: (identity: {
    taskId: string;
    childId: string;
    attempt: number;
    runtimeId: string | null;
  }) => Promise<{ status: HarnessStatus; sessionFile?: string; title?: string }>,
  onError: (error: unknown, taskId: string) => void,
): Promise<NativeBinding[]> {
  const latest = new Map<string, Task>();
  for (const row of rows) {
    const previous = latest.get(row.taskId);
    if (!previous || row.attempt >= previous.attempt) latest.set(row.taskId, row);
  }
  return Promise.all(
    [...latest.values()].map(async (row): Promise<NativeBinding> => {
      const identity = {
        taskId: row.taskId,
        childId: row.childId,
        attempt: row.attempt,
        runtimeId: row.runtimeId,
      };
      let source: Awaited<ReturnType<typeof resolve>> = { status: row.status };
      try {
        source = await resolve(identity);
      } catch (error) {
        onError(error, row.taskId);
      }
      return {
        ...identity,
        status: nativeStatus[source.status],
        agent: source.title ?? row.title,
        ...(source.sessionFile ? { sessionFile: source.sessionFile } : {}),
      };
    }),
  );
}

export async function reconcileNativeSubagentsOnce(
  sessionId: string,
  previousRevision: string | undefined,
  service: any,
  delivery: NativeSubagentDelivery,
  isCurrent: () => boolean,
  send: (bindings: NativeBinding[]) => void,
  onError: (error: unknown, taskId: string) => void,
): Promise<string | undefined> {
  const rows: Task[] = [];
  let cursor: string | undefined;
  let revision: string | undefined;
  do {
    const page = await service.list({
      sessionId,
      limit: 50,
      ...(!cursor && previousRevision ? { previousRevision } : {}),
      ...(cursor ? { cursor } : {}),
    });
    if (page.unchanged) return undefined;
    rows.push(...page.items);
    if (!cursor) revision = page.revision;
    cursor = page.nextCursor;
  } while (cursor);
  const bindings = await canonicalNativeBindings(
    rows,
    (identity) => service.sessionSource({ sessionId, ...identity }),
    onError,
  );
  if (!isCurrent()) return undefined;
  for (const batch of batchNativeBindings(delivery.changed(bindings))) {
    send(batch);
    delivery.markSent(batch);
  }
  return revision;
}

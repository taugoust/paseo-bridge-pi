type Task = {
  taskId: string;
  childId: string;
  groupId: string;
  runtimeId: string | null;
  attempt: number;
  status: string;
  title: string;
};

type Source = {
  taskId: string;
  childId: string;
  groupId: string;
  runtimeId: string | null;
  attempt: number;
  status: string;
  sessionFile?: string;
  title?: string;
};

export const HARNESS_SUBAGENTS_PREFIX = "PI_HARNESS_SUBAGENTS_V2:";

export type NativeBinding = {
  taskId: string;
  childId: string;
  attempt: number;
  runtimeId: string | null;
  status: string;
  agent: string;
  task: string;
  sessionFile?: string;
};

export function nativeRevisionCanCommit(rows: Task[], bindings: NativeBinding[]): boolean {
  const taskIds = new Set(rows.map((row) => row.taskId));
  return (
    bindings.length === taskIds.size &&
    bindings.every((binding) => taskIds.has(binding.taskId) && Boolean(binding.sessionFile))
  );
}

export function serializeNativeBindings(bindings: NativeBinding[]): string {
  return `${HARNESS_SUBAGENTS_PREFIX}${JSON.stringify({ version: 2, bindings })}`;
}

export function batchNativeBindings(bindings: NativeBinding[]): NativeBinding[][] {
  const batches: NativeBinding[][] = [];
  let batch: NativeBinding[] = [];
  for (const binding of bindings) {
    const next = [...batch, binding];
    const bytes = Buffer.byteLength(JSON.stringify({ version: 2, bindings: next }));
    if ((next.length > 128 || bytes > 48 * 1024) && batch.length) {
      batches.push(batch);
      batch = [binding];
    } else batch = next;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function createSerializedRefresh(refresh: () => Promise<void>): () => Promise<void> {
  let flight: Promise<void> | undefined;
  let again = false;
  return async () => {
    if (flight) {
      again = true;
      return flight;
    }
    const current = (async () => {
      do {
        again = false;
        await refresh();
      } while (again);
    })();
    flight = current;
    try {
      await current;
    } finally {
      if (flight === current) flight = undefined;
    }
  };
}

export class NativeSubagentDelivery {
  private readonly sent = new Map<string, string>();

  reset(): void {
    this.sent.clear();
  }

  changed(bindings: NativeBinding[]): NativeBinding[] {
    return bindings.filter((binding) => {
      const fingerprint = JSON.stringify(binding);
      if (this.sent.get(binding.taskId) === fingerprint) return false;
      this.sent.set(binding.taskId, fingerprint);
      return true;
    });
  }
}

export async function canonicalNativeBindings(
  rows: Task[],
  resolve: (identity: {
    taskId: string;
    childId: string;
    attempt: number;
    runtimeId: string | null;
  }) => Promise<Source>,
): Promise<NativeBinding[]> {
  const latest = new Map<string, Task>();
  for (const row of rows) {
    const previous = latest.get(row.taskId);
    if (!previous || row.attempt >= previous.attempt) latest.set(row.taskId, row);
  }
  return (
    await Promise.all(
      [...latest.values()].map(async (row): Promise<NativeBinding | undefined> => {
        const identity = {
          taskId: row.taskId,
          childId: row.childId,
          attempt: row.attempt,
          runtimeId: row.runtimeId,
        };
        let source: Source;
        try {
          source = await resolve(identity);
        } catch {
          return undefined;
        }
        if (
          source.taskId !== row.taskId ||
          source.childId !== row.childId ||
          source.attempt !== row.attempt ||
          source.runtimeId !== row.runtimeId ||
          source.groupId !== row.groupId
        )
          return undefined;
        return {
          ...identity,
          status: source.status,
          agent: source.title ?? row.title,
          task: row.title,
          ...(source.sessionFile ? { sessionFile: source.sessionFile } : {}),
        };
      }),
    )
  ).filter((binding): binding is NativeBinding => binding !== undefined);
}

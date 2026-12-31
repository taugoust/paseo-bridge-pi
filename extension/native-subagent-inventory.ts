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
  /** Pane cleanup lifecycle, independent of status. A reaped task leaves Paseo's view. */
  reaped?: boolean;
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

/** Delivery marker for a task Paseo was told is reaped. */
const REAPED = "reaped";

/** `reaped` lists task IDs whose workers were reaped; Paseo archives their rows. Paseo
 * releases without reaped support reject a payload with that key, so it goes in its own
 * message with empty `bindings` and those releases drop only that message. */
export function serializeNativeBindings(bindings: NativeBinding[], reaped: string[] = []): string {
  return `${HARNESS_SUBAGENTS_PREFIX}${JSON.stringify({
    version: 2,
    bindings,
    ...(reaped.length ? { reaped } : {}),
  })}`;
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

export async function reconcileNativeSubagentsOnce(
  sessionId: string,
  previousRevision: string | undefined,
  service: any,
  delivery: Map<string, string>,
  isCurrent: () => boolean,
  send: (bindings: NativeBinding[], reaped: string[]) => void,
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
  const attempts = new Map<string, Task[]>();
  for (const row of rows) attempts.set(row.taskId, [...(attempts.get(row.taskId) ?? []), row]);
  const newest = (candidates: Task[]) =>
    candidates.reduce((best, row) => (row.attempt > best.attempt ? row : best));
  const delivered = (taskId: string) => {
    const value = delivery.get(taskId);
    return value && value !== REAPED ? (JSON.parse(value) as NativeBinding) : undefined;
  };
  // A reaped task is never published. Paseo keeps rows across reconnects and daemon restarts,
  // so it is named in `reaped` instead. The delivery map starts empty per attachment, so each
  // attachment names every reaped task once.
  // A task is reaped only once every attempt is. A reaped attempt never hides a live one, even
  // one with the same attempt number.
  const live: Task[] = [];
  const reaped: Task[] = [];
  for (const [taskId, taskRows] of attempts) {
    const unreaped = taskRows.filter((row) => row.reaped !== true);
    if (unreaped.length) live.push(newest(unreaped));
    else if (delivery.get(taskId) !== REAPED) reaped.push(newest(taskRows));
  }
  // A row this attachment published keeps its final status even when the task finished and was
  // reaped between two reconciliations.
  const finalBindings = reaped.flatMap((row) => {
    const previous = delivered(row.taskId);
    return previous?.attempt === row.attempt && previous.status !== nativeStatus[row.status]
      ? [{ ...previous, status: nativeStatus[row.status] }]
      : [];
  });
  const liveBindings = await Promise.all(
    live.map(async (row): Promise<NativeBinding> => {
      const previous = delivered(row.taskId);
      if (
        previous?.taskId === row.taskId &&
        previous.attempt === row.attempt &&
        previous.status === nativeStatus[row.status] &&
        previous.sessionFile
      )
        return previous;
      const identity = {
        taskId: row.taskId,
        childId: row.childId,
        attempt: row.attempt,
        runtimeId: row.runtimeId,
      };
      let source: { status: HarnessStatus; sessionFile?: string; title?: string } = {
        status: row.status,
      };
      try {
        source = await service.sessionSource({ sessionId, ...identity });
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
  if (!isCurrent()) return undefined;
  const changed = [...liveBindings, ...finalBindings].filter(
    (binding) => delivery.get(binding.taskId) !== JSON.stringify(binding),
  );
  for (const batch of batchNativeBindings(changed)) {
    send(batch, []);
    for (const binding of batch) delivery.set(binding.taskId, JSON.stringify(binding));
  }
  for (let i = 0; i < reaped.length; i += 128) {
    const batch = reaped.slice(i, i + 128).map((row) => row.taskId);
    send([], batch);
    for (const taskId of batch) delivery.set(taskId, REAPED);
  }
  return revision;
}

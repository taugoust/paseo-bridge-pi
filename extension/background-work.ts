export const PI_BACKGROUND_WORK_PREFIX = "PI_BACKGROUND_WORK_V1:";
export const MAX_BACKGROUND_WORK_ITEMS = 20_000;
export const MAX_BACKGROUND_WORK_MESSAGE_BYTES = 100 * 1024 * 1024;
const JOB_PAGE_SIZE = 50;

type Job = { jobId: string; status: string; name?: string; fromSubagent?: boolean };

type JobService = {
  protocol: number;
  sessionId: string;
  list(input: {
    sessionId: string;
    limit: number;
    cursor?: string;
    previousRevision?: string;
  }): Promise<{
    /** Only the first page answers an unchanged inventory, with no other fields. */
    unchanged?: true;
    revision?: string;
    state: string;
    sessionId: string;
    items: Job[];
    nextCursor?: string;
  }>;
  watches?(input: { sessionId: string }): Promise<Array<{ watchId: string; name: string }>>;
};

export type PiBackgroundWorkItem = {
  id: string;
  kind: string;
  description: string | null;
};

export type PiBackgroundWorkSnapshot = {
  sessionId: string;
  runtimeEpoch: string;
  items: PiBackgroundWorkItem[];
  jobsAvailable: boolean;
  /** The job inventory's revision when it was read in full. */
  jobsRevision?: string;
};

export function capturePiBackgroundWorkServices(input: {
  sessionId: string;
  readHarnessRegistry(): unknown;
  isBaseCurrent(): boolean;
}): {
  jobs?: JobService;
  isCurrent(): boolean;
} {
  const registry = input.readHarnessRegistry() as
    { protocol?: unknown; jobs?: unknown } | undefined;
  const registryProtocol = registry?.protocol;
  const rawJobs = registry?.jobs as
    { protocol?: unknown; sessionId?: unknown; list?: unknown; watches?: unknown } | undefined;
  const jobsProtocol = rawJobs?.protocol;
  const jobsSessionId = rawJobs?.sessionId;
  const jobsList = rawJobs?.list;
  const jobsWatches = rawJobs?.watches;
  const jobs =
    registryProtocol === 1 &&
    jobsProtocol === 1 &&
    jobsSessionId === input.sessionId &&
    typeof jobsList === "function"
      ? (rawJobs as JobService)
      : undefined;

  return {
    jobs,
    isCurrent: () =>
      input.isBaseCurrent() &&
      input.readHarnessRegistry() === registry &&
      registry?.protocol === registryProtocol &&
      registry?.jobs === rawJobs &&
      rawJobs?.protocol === jobsProtocol &&
      rawJobs?.sessionId === jobsSessionId &&
      rawJobs?.list === jobsList &&
      rawJobs?.watches === jobsWatches,
  };
}

class StaleBackgroundWorkSnapshot extends Error {}

async function readJobs(
  service: JobService | undefined,
  sessionId: string,
  current: () => boolean,
  previousRevision: string | undefined,
  previousItems: PiBackgroundWorkItem[],
): Promise<{ available: boolean; items: PiBackgroundWorkItem[]; revision?: string }> {
  if (service?.protocol !== 1 || service.sessionId !== sessionId || !service.list)
    return { available: false, items: [] };
  try {
    const watches = service.watches ? await service.watches({ sessionId }) : [];
    const monitors = watches.map((watch) => ({
      id: `pi-watch:${watch.watchId}`,
      kind: "monitor",
      description: watch.name,
    }));
    const jobs = new Map<string, Job>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    let revision: string | undefined;
    do {
      if (!current()) throw new StaleBackgroundWorkSnapshot();
      const page = await service.list({
        sessionId,
        limit: JOB_PAGE_SIZE,
        ...(cursor ? { cursor } : { previousRevision }),
      });
      if (!current()) throw new StaleBackgroundWorkSnapshot();
      if (page.unchanged)
        return {
          available: true,
          items: [...previousItems.filter((item) => item.kind === "shell"), ...monitors],
          revision: previousRevision,
        };
      revision ??= page.revision;
      if (
        page?.state !== "available" ||
        page.sessionId !== sessionId ||
        !Array.isArray(page.items) ||
        page.items.length > JOB_PAGE_SIZE
      )
        return { available: false, items: [] };
      for (const job of page.items) {
        if (
          typeof job?.jobId !== "string" ||
          !/^job-[a-f0-9]{24}$/.test(job.jobId) ||
          typeof job.status !== "string" ||
          job.status.length > 40 ||
          (job.name !== undefined && (typeof job.name !== "string" || job.name.length > 500))
        )
          return { available: false, items: [] };
        jobs.set(job.jobId, job);
      }
      if (jobs.size > MAX_BACKGROUND_WORK_ITEMS) return { available: false, items: [] };
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (
          typeof cursor !== "string" ||
          cursor.length > 1024 ||
          seen.has(cursor) ||
          seen.size >= 400
        )
          return { available: false, items: [] };
        seen.add(cursor);
      }
    } while (cursor);
    const items = [...jobs.values()]
      .filter(
        (job) =>
          !job.fromSubagent && ["starting", "launching", "pending", "running"].includes(job.status),
      )
      .map((job) => ({
        id: `pi-job:${job.jobId}`,
        kind: "shell",
        description: job.name ?? null,
      }));
    return { available: true, items: [...items, ...monitors], revision };
  } catch (error) {
    if (error instanceof StaleBackgroundWorkSnapshot) throw error;
    return { available: false, items: [] };
  }
}

export async function collectPiBackgroundWork(input: {
  sessionId: string;
  runtimeEpoch: string;
  jobs?: JobService;
  isCurrent(): boolean;
  previousRevision?: string;
  previousItems?: PiBackgroundWorkItem[];
}): Promise<PiBackgroundWorkSnapshot | undefined> {
  const current = input.isCurrent;
  if (!current()) return undefined;
  let jobs: Awaited<ReturnType<typeof readJobs>>;
  try {
    jobs = await readJobs(
      input.jobs,
      input.sessionId,
      current,
      input.previousRevision,
      input.previousItems ?? [],
    );
  } catch (error) {
    if (!current() || error instanceof StaleBackgroundWorkSnapshot) return undefined;
    throw error;
  }
  if (!current()) return undefined;
  return {
    sessionId: input.sessionId,
    runtimeEpoch: input.runtimeEpoch,
    items: jobs.items,
    jobsAvailable: jobs.available,
    jobsRevision: jobs.revision,
  };
}

export function createPiBackgroundWorkRequest(message: string, id: string) {
  return {
    type: "extension_ui_request" as const,
    id,
    method: "paseo_background_work" as const,
    message,
  };
}

export function createPiBackgroundWorkPublisher(input: {
  load(
    previousRevision: string | undefined,
    previousItems: PiBackgroundWorkItem[],
  ): Promise<PiBackgroundWorkSnapshot | undefined>;
  isCurrent?(snapshot: PiBackgroundWorkSnapshot): boolean;
  send(request: ReturnType<typeof createPiBackgroundWorkRequest>): void;
  requestId(): string;
  onError?(error: unknown): void;
  intervalMs?: number;
  schedule?(callback: () => void, intervalMs: number): () => void;
}) {
  const intervalMs = input.intervalMs ?? 5000;
  const schedule =
    input.schedule ??
    ((callback: () => void, milliseconds: number) => {
      const timer = setInterval(callback, milliseconds);
      return () => clearInterval(timer);
    });
  let active = false;
  let generation = 0;
  let cancelTimer: (() => void) | undefined;
  let lastMessage: string | undefined;
  let lastRevision: string | undefined;
  let lastItems: PiBackgroundWorkItem[] = [];
  let flight: { generation: number; promise: Promise<void> } | undefined;

  const refresh = async (): Promise<void> => {
    if (!active) return;
    const currentGeneration = generation;
    if (flight?.generation === currentGeneration) return flight.promise;
    const current = async () => {
      const snapshot = await input.load(lastRevision, lastItems);
      if (
        !active ||
        generation !== currentGeneration ||
        !snapshot ||
        (input.isCurrent && !input.isCurrent(snapshot))
      )
        return;
      const message = serializePiBackgroundWorkSnapshot(snapshot);
      if (!message) {
        input.onError?.(
          new Error("Paseo background-work snapshot exceeds its safe transport limit"),
        );
        return;
      }
      if (message !== lastMessage) {
        if (!active || generation !== currentGeneration || input.isCurrent?.(snapshot) === false)
          return;
        input.send(createPiBackgroundWorkRequest(message, input.requestId()));
        lastMessage = message;
      }
      lastRevision = snapshot.jobsRevision;
      lastItems = snapshot.items;
    };
    const promise = current();
    const owned = { generation: currentGeneration, promise };
    flight = owned;
    try {
      await promise;
    } catch (error) {
      if (active && generation === currentGeneration) input.onError?.(error);
    } finally {
      if (flight === owned) flight = undefined;
    }
  };

  return {
    start(): Promise<void> {
      if (active) return refresh();
      active = true;
      generation++;
      lastMessage = undefined;
      lastRevision = undefined;
      lastItems = [];
      cancelTimer = schedule(() => void refresh(), intervalMs);
      return refresh();
    },
    refresh,
    stop(): void {
      active = false;
      generation++;
      lastMessage = undefined;
      lastRevision = undefined;
      lastItems = [];
      cancelTimer?.();
      cancelTimer = undefined;
    },
  };
}

export function serializePiBackgroundWorkSnapshot(
  snapshot: Pick<PiBackgroundWorkSnapshot, "sessionId" | "runtimeEpoch" | "items">,
): string | undefined {
  if (snapshot.items.length > MAX_BACKGROUND_WORK_ITEMS) return undefined;
  const message =
    PI_BACKGROUND_WORK_PREFIX +
    JSON.stringify({
      sessionId: snapshot.sessionId,
      runtimeEpoch: snapshot.runtimeEpoch,
      items: snapshot.items,
    });
  return Buffer.byteLength(message, "utf8") <= MAX_BACKGROUND_WORK_MESSAGE_BYTES
    ? message
    : undefined;
}

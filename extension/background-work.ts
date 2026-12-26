export const PI_BACKGROUND_WORK_PREFIX = "PI_BACKGROUND_WORK_V1:";
export const MAX_BACKGROUND_WORK_ITEMS = 20_000;
export const MAX_BACKGROUND_WORK_MESSAGE_BYTES = 100 * 1024 * 1024;
const JOB_PAGE_SIZE = 50;

type JobService = {
  protocol: number;
  sessionId: string;
  list(input: { sessionId: string; limit: number; cursor?: string }): Promise<{
    state: string;
    sessionId: string;
    items: Array<{ jobId: string; status: string; name?: string }>;
    nextCursor?: string;
  }>;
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
    { protocol?: unknown; sessionId?: unknown; list?: unknown } | undefined;
  const jobsProtocol = rawJobs?.protocol;
  const jobsSessionId = rawJobs?.sessionId;
  const jobsList = rawJobs?.list;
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
      rawJobs?.list === jobsList,
  };
}

class StaleBackgroundWorkSnapshot extends Error {}

async function readJobs(
  service: JobService | undefined,
  sessionId: string,
  current: () => boolean,
): Promise<{ available: boolean; items: PiBackgroundWorkItem[] }> {
  if (service?.protocol !== 1 || service.sessionId !== sessionId || !service.list)
    return { available: false, items: [] };
  try {
    const jobs = new Map<string, { jobId: string; status: string; name?: string }>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      if (!current()) throw new StaleBackgroundWorkSnapshot();
      const page = await service.list({
        sessionId,
        limit: JOB_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
      if (!current()) throw new StaleBackgroundWorkSnapshot();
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
      .filter((job) => ["starting", "launching", "pending", "running"].includes(job.status))
      .map((job) => ({
        id: `pi-job:${job.jobId}`,
        kind: "background_job",
        description: typeof job.name === "string" ? job.name : null,
      }));
    return { available: true, items };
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
}): Promise<PiBackgroundWorkSnapshot | undefined> {
  const current = input.isCurrent;
  if (!current()) return undefined;
  let jobs: Awaited<ReturnType<typeof readJobs>>;
  try {
    jobs = await readJobs(input.jobs, input.sessionId, current);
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
  load(): Promise<PiBackgroundWorkSnapshot | undefined>;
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
  let flight: { generation: number; promise: Promise<void> } | undefined;

  const refresh = async (): Promise<void> => {
    if (!active) return;
    const currentGeneration = generation;
    if (flight?.generation === currentGeneration) return flight.promise;
    const current = async () => {
      const snapshot = await input.load();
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
      if (message === lastMessage) return;
      if (!active || generation !== currentGeneration || input.isCurrent?.(snapshot) === false)
        return;
      input.send(createPiBackgroundWorkRequest(message, input.requestId()));
      lastMessage = message;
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
      cancelTimer = schedule(() => void refresh(), intervalMs);
      return refresh();
    },
    refresh,
    stop(): void {
      active = false;
      generation++;
      lastMessage = undefined;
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

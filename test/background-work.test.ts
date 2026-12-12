import assert from "node:assert/strict";
import test from "node:test";
import {
  capturePiBackgroundWorkServices,
  collectPiBackgroundWork,
  createPiBackgroundWorkPublisher,
  createPiBackgroundWorkRequest,
  serializePiBackgroundWorkSnapshot,
} from "../extension/background-work.ts";

const sessionId = "session";
const runtimeEpoch = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const job = (suffix: string, status: string, name = suffix) => ({
  jobId: `job-${suffix.repeat(24)}`,
  status,
  name,
});
const foreground = (tasks: any[]) => ({
  protocol: 1,
  sessionId,
  epoch: "foreground-epoch",
  async execute(request: any) {
    assert.deepEqual(request, {
      operation: "list",
      sessionId,
      epoch: "foreground-epoch",
    });
    return {
      protocol: 1,
      sessionId,
      epoch: "foreground-epoch",
      state: "available",
      tasks,
    };
  },
});
const task = (taskId: string, status: string) => ({
  taskId,
  attempt: 1,
  title: `Task ${taskId}`,
  status,
});

test("background work includes all running job pages and pill-counted foreground states only", async () => {
  const pages = [
    [job("a", "starting", "Starting job"), job("b", "running", "Running job"), job("c", "waiting")],
    [
      job("d", "launching", "Launching job"),
      job("e", "pending", "Pending job"),
      job("f", "completed"),
    ],
  ];
  let pageIndex = 0;
  const snapshot = await collectPiBackgroundWork({
    sessionId,
    runtimeEpoch,
    jobs: {
      protocol: 1,
      sessionId,
      async list({ cursor }) {
        assert.equal(cursor, pageIndex ? "page-2" : undefined);
        const page = pages[pageIndex++];
        return {
          state: "available",
          sessionId,
          items: page,
          ...(pageIndex === 1 ? { nextCursor: "page-2" } : {}),
        };
      },
    },
    foreground: foreground([
      task("starting", "starting"),
      task("launching", "launching"),
      task("running", "running"),
      task("pending", "pending"),
      task("input", "waiting-input"),
      task("permission", "waiting-permission"),
      task("idle", "waiting"),
      task("done", "completed"),
    ]),
    isCurrent: () => true,
  });
  assert.ok(snapshot);
  assert.equal(snapshot.jobsAvailable, true);
  assert.equal(snapshot.foregroundAvailable, true);
  assert.deepEqual(snapshot.items, [
    {
      id: `pi-job:${job("a", "starting").jobId}`,
      kind: "background_job",
      description: "Starting job",
    },
    {
      id: `pi-job:${job("b", "running").jobId}`,
      kind: "background_job",
      description: "Running job",
    },
    {
      id: `pi-job:${job("d", "launching").jobId}`,
      kind: "background_job",
      description: "Launching job",
    },
    {
      id: `pi-job:${job("e", "pending").jobId}`,
      kind: "background_job",
      description: "Pending job",
    },
    { id: "pi-foreground-task:starting:1", kind: "foreground_task", description: "Task starting" },
    {
      id: "pi-foreground-task:launching:1",
      kind: "foreground_task",
      description: "Task launching",
    },
    { id: "pi-foreground-task:running:1", kind: "foreground_task", description: "Task running" },
    { id: "pi-foreground-task:pending:1", kind: "foreground_task", description: "Task pending" },
    {
      id: "pi-foreground-task:input:1",
      kind: "foreground_task",
      description: "Task input (waiting for input)",
    },
    {
      id: "pi-foreground-task:permission:1",
      kind: "foreground_task",
      description: "Task permission (waiting for permission)",
    },
  ]);
  assert.equal(pageIndex, 2);
});

test("unavailable inventories clear only their own rows and stale identity is never published", async () => {
  const snapshot = await collectPiBackgroundWork({
    sessionId,
    runtimeEpoch,
    jobs: {
      protocol: 1,
      sessionId,
      async list() {
        throw new Error("jobs unavailable");
      },
    },
    foreground: foreground([task("live", "running")]),
    isCurrent: () => true,
  });
  assert.ok(snapshot);
  assert.equal(snapshot.jobsAvailable, false);
  assert.equal(snapshot.foregroundAvailable, true);
  assert.deepEqual(snapshot.items, [
    { id: "pi-foreground-task:live:1", kind: "foreground_task", description: "Task live" },
  ]);
  assert.equal(
    await collectPiBackgroundWork({
      sessionId,
      runtimeEpoch,
      foreground: foreground([task("live", "running")]),
      isCurrent: () => false,
    }),
    undefined,
  );
});

test("malformed job pagination is not silently truncated and event uses the exact wire shape", async () => {
  const snapshot = await collectPiBackgroundWork({
    sessionId,
    runtimeEpoch,
    jobs: {
      protocol: 1,
      sessionId,
      async list() {
        return {
          state: "available",
          sessionId,
          items: [job("a", "running")],
          nextCursor: "repeated",
        };
      },
    },
    foreground: foreground([]),
    isCurrent: () => true,
  });
  assert.ok(snapshot);
  assert.equal(snapshot.jobsAvailable, false);
  assert.deepEqual(snapshot.items, []);
  const message = serializePiBackgroundWorkSnapshot(snapshot);
  assert.equal(
    message,
    `PI_BACKGROUND_WORK_V1:{"sessionId":"${sessionId}","runtimeEpoch":"${runtimeEpoch}","items":[]}`,
  );
  assert.deepEqual(createPiBackgroundWorkRequest(message!, "request-id"), {
    type: "extension_ui_request",
    id: "request-id",
    method: "paseo_background_work",
    message,
  });
});

test("captured registry boundary publishes independent sources and suppresses replaced-service reads", async () => {
  const liveJobService = {
    protocol: 1,
    sessionId,
    async list() {
      return { state: "available", sessionId, items: [job("a", "running")] };
    },
  };
  const capture = (readRegistry: () => unknown, readForeground: () => unknown) =>
    capturePiBackgroundWorkServices({
      sessionId,
      readHarnessRegistry: readRegistry,
      readForegroundService: readForeground,
      isBaseCurrent: () => true,
    });
  let jobsRegistry: unknown = { protocol: 1, jobs: liveJobService };
  const currentJobs = capture(
    () => jobsRegistry,
    () => undefined,
  );
  const jobsOnly = await collectPiBackgroundWork({
    sessionId,
    runtimeEpoch,
    ...currentJobs,
  });
  assert.ok(jobsOnly);
  assert.equal(jobsOnly.jobsAvailable, true);
  assert.equal(jobsOnly.foregroundAvailable, false);
  assert.deepEqual(jobsOnly.items, [
    { id: `pi-job:${job("a", "running").jobId}`, kind: "background_job", description: "a" },
  ]);

  const foregroundService = foreground([task("live", "running")]);
  let invalidJobsRegistry: unknown = {
    protocol: 1,
    jobs: { protocol: 1, sessionId: "previous-session", list() {} },
  };
  const foregroundOnly = capture(
    () => invalidJobsRegistry,
    () => foregroundService,
  );
  const foregroundSnapshot = await collectPiBackgroundWork({
    sessionId,
    runtimeEpoch,
    ...foregroundOnly,
  });
  assert.ok(foregroundSnapshot);
  assert.equal(foregroundSnapshot.jobsAvailable, false);
  assert.equal(foregroundSnapshot.foregroundAvailable, true);
  assert.deepEqual(foregroundSnapshot.items, [
    { id: "pi-foreground-task:live:1", kind: "foreground_task", description: "Task live" },
  ]);

  const noSources = capture(
    () => undefined,
    () => undefined,
  );
  const cleared = await collectPiBackgroundWork({ sessionId, runtimeEpoch, ...noSources });
  assert.ok(cleared);
  assert.deepEqual(
    cleared.items,
    [],
    "both unavailable inventories replace old work with an empty list",
  );
  let publishedRegistry: unknown = { protocol: 1, jobs: liveJobService };
  const publishedRequests: any[] = [];
  const clearingPublisher = createPiBackgroundWorkPublisher({
    load: () => {
      const sources = capture(
        () => publishedRegistry,
        () => undefined,
      );
      return collectPiBackgroundWork({ sessionId, runtimeEpoch, ...sources });
    },
    send: (request) => publishedRequests.push(request),
    requestId: () => `clear-${publishedRequests.length}`,
    schedule: () => () => {},
  });
  await clearingPublisher.start();
  assert.match(publishedRequests[0].message, /pi-job:/);
  publishedRegistry = undefined;
  await clearingPublisher.refresh();
  assert.match(publishedRequests[1].message, /"items":\[\]/);
  clearingPublisher.stop();

  let resolvePage!: (page: {
    state: string;
    sessionId: string;
    items: ReturnType<typeof job>[];
  }) => void;
  const pendingJobs = {
    protocol: 1,
    sessionId,
    list: () =>
      new Promise<{
        state: string;
        sessionId: string;
        items: ReturnType<typeof job>[];
      }>((resolve) => {
        resolvePage = resolve;
      }),
  };
  let registry: unknown = { protocol: 1, jobs: pendingJobs };
  const replaced = capture(
    () => registry,
    () => undefined,
  );
  const pending = collectPiBackgroundWork({ sessionId, runtimeEpoch, ...replaced });
  registry = { protocol: 1, jobs: liveJobService };
  resolvePage({ state: "available", sessionId, items: [job("b", "running")] });
  assert.equal(await pending, undefined, "registry replacement cannot publish a late page");
});

test("publisher snapshots initially and periodically, deduplicates, clears on detach, and resends after reconnect", async () => {
  let snapshot = {
    sessionId,
    runtimeEpoch,
    items: [{ id: "pi-job:one", kind: "background_job", description: "One" }],
    jobsAvailable: true,
    foregroundAvailable: true,
  };
  const requests: unknown[] = [];
  const schedules: { callback: () => void; intervalMs: number; active: boolean }[] = [];
  let requestId = 0;
  const publisher = createPiBackgroundWorkPublisher({
    load: async () => snapshot,
    send: (request) => requests.push(request),
    requestId: () => `request-${++requestId}`,
    schedule(callback, intervalMs) {
      const schedule = { callback, intervalMs, active: true };
      schedules.push(schedule);
      return () => {
        schedule.active = false;
      };
    },
  });

  await publisher.start();
  assert.equal(schedules[0].intervalMs, 5000);
  assert.equal(requests.length, 1, "attachment publishes the initial full replacement");
  await publisher.refresh();
  assert.equal(requests.length, 1, "unchanged idle snapshots are deduplicated");

  snapshot = {
    ...snapshot,
    items: [{ id: "pi-job:two", kind: "background_job", description: "Two" }],
  };
  schedules[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 2, "the periodic idle poll publishes changed work");

  snapshot = { ...snapshot, items: [] };
  await publisher.refresh();
  assert.equal(requests.length, 3, "an empty inventory clears native status");
  publisher.stop();
  assert.equal(schedules[0].active, false);
  snapshot = {
    ...snapshot,
    items: [{ id: "pi-job:three", kind: "background_job", description: "Three" }],
  };
  await publisher.refresh();
  assert.equal(requests.length, 3, "detached publishers do not send");

  await publisher.start();
  assert.equal(
    requests.length,
    4,
    "reconnect sends an initial snapshot even when the content is unchanged",
  );
  publisher.stop();
});

test("publisher suppresses an old asynchronous snapshot across detach and reconnect", async () => {
  const deferred: ((snapshot: any) => void)[] = [];
  const requests: any[] = [];
  const publisher = createPiBackgroundWorkPublisher({
    load: () => new Promise((resolve) => deferred.push(resolve)),
    send: (request) => requests.push(request),
    requestId: () => `request-${requests.length}`,
    schedule: () => () => {},
  });
  const oldStart = publisher.start();
  publisher.stop();
  const newStart = publisher.start();
  deferred[1]({
    sessionId,
    runtimeEpoch,
    items: [{ id: "pi-job:new", kind: "background_job", description: "New" }],
    jobsAvailable: true,
    foregroundAvailable: true,
  });
  await newStart;
  deferred[0]({
    sessionId,
    runtimeEpoch,
    items: [{ id: "pi-job:old", kind: "background_job", description: "Old" }],
    jobsAvailable: true,
    foregroundAvailable: true,
  });
  await oldStart;
  assert.equal(requests.length, 1);
  assert.match(requests[0].message, /pi-job:new/);
  assert.doesNotMatch(requests[0].message, /pi-job:old/);
  publisher.stop();
});

test("publisher revalidates the captured registry immediately before sending", async () => {
  let current = true;
  let resolveSnapshot!: (snapshot: any) => void;
  const requests: unknown[] = [];
  const publisher = createPiBackgroundWorkPublisher({
    load: () => new Promise((resolve) => (resolveSnapshot = resolve)),
    isCurrent: () => current,
    send: (request) => requests.push(request),
    requestId: () => "request-id",
    schedule: () => () => {},
  });
  const start = publisher.start();
  resolveSnapshot({
    sessionId,
    runtimeEpoch,
    items: [{ id: "pi-job:stale", kind: "background_job", description: "Stale" }],
    jobsAvailable: true,
    foregroundAvailable: true,
  });
  current = false;
  await start;
  assert.deepEqual(requests, [], "a snapshot invalidated after reading cannot be sent");
  publisher.stop();
});

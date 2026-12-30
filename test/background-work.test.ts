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
test("composer includes only own running shell jobs across all pages", async () => {
  const pages = [
    [job("a", "starting", "Starting job"), job("b", "running", "Running job"), job("c", "waiting")],
    [
      job("d", "launching", "Launching job"),
      job("e", "pending", "Pending job"),
      job("f", "completed"),
      { ...job("0", "running"), fromSubagent: true },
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
    isCurrent: () => true,
  });
  assert.ok(snapshot);
  assert.equal(snapshot.jobsAvailable, true);
  assert.deepEqual(
    snapshot.items,
    [pages[0][0], pages[0][1], pages[1][0], pages[1][1]].map((job) => ({
      id: `pi-job:${job.jobId}`,
      kind: "shell",
      description: job.name,
    })),
  );
  assert.equal(pageIndex, 2);
});

test("an unavailable job inventory clears its rows and stale identity is never published", async () => {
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
    isCurrent: () => true,
  });
  assert.ok(snapshot);
  assert.equal(snapshot.jobsAvailable, false);
  assert.deepEqual(snapshot.items, []);
  assert.equal(
    await collectPiBackgroundWork({
      sessionId,
      runtimeEpoch,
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

test("publisher refreshes monitors despite unchanged shell jobs and suppresses replaced-service reads", async () => {
  const previousRevisions: (string | undefined)[] = [];
  let watches: { watchId: string; name: string }[] = [];
  const liveJobService = {
    protocol: 1,
    sessionId,
    async list({ previousRevision }: { previousRevision?: string }) {
      previousRevisions.push(previousRevision);
      if (previousRevision === "r1") return { unchanged: true as const, revision: "r1" };
      return { revision: "r1", state: "available", sessionId, items: [job("a", "running")] };
    },
    async watches() {
      return watches;
    },
  };
  const capture = (readRegistry: () => unknown) =>
    capturePiBackgroundWorkServices({
      sessionId,
      readHarnessRegistry: readRegistry,
      isBaseCurrent: () => true,
    });
  let publishedRegistry: unknown = { protocol: 1, jobs: liveJobService };
  const publishedRequests: any[] = [];
  const clearingPublisher = createPiBackgroundWorkPublisher({
    load: (previousRevision, previousItems) =>
      collectPiBackgroundWork({
        sessionId,
        runtimeEpoch,
        ...capture(() => publishedRegistry),
        previousRevision,
        previousItems,
      }),
    send: (request) => publishedRequests.push(request),
    requestId: () => `clear-${publishedRequests.length}`,
    schedule: () => () => {},
  });
  await clearingPublisher.start();
  assert.match(publishedRequests[0].message, /pi-job:/);
  await clearingPublisher.refresh();
  assert.equal(publishedRequests.length, 1, "an unchanged inventory is not republished");
  watches = [{ watchId: `watch-${"b".repeat(24)}`, name: "Build log" }];
  await clearingPublisher.refresh();
  const items = JSON.parse(publishedRequests[1].message.split("PI_BACKGROUND_WORK_V1:")[1]).items;
  assert.deepEqual(
    items.map((item: any) => [item.id, item.kind]),
    [
      [`pi-job:${job("a", "running").jobId}`, "shell"],
      [`pi-watch:${watches[0].watchId}`, "monitor"],
    ],
  );
  watches = [];
  await clearingPublisher.refresh();
  assert.equal(publishedRequests[2].message, publishedRequests[0].message);
  clearingPublisher.stop();
  await clearingPublisher.start();
  assert.deepEqual(previousRevisions, [undefined, "r1", "r1", "r1", undefined]);
  assert.match(publishedRequests[3].message, /pi-job:/, "a reconnect publishes in full");
  publishedRegistry = undefined;
  await clearingPublisher.refresh();
  assert.match(publishedRequests[4].message, /"items":\[\]/);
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
      new Promise<Parameters<typeof resolvePage>[0]>((resolve) => {
        resolvePage = resolve;
      }),
  };
  let registry: unknown = { protocol: 1, jobs: pendingJobs };
  const replaced = capture(() => registry);
  const pending = collectPiBackgroundWork({ sessionId, runtimeEpoch, ...replaced });
  registry = { protocol: 1, jobs: liveJobService };
  resolvePage({ state: "available", sessionId, items: [job("b", "running")] });
  assert.equal(await pending, undefined, "registry replacement cannot publish a late page");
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
  });
  await newStart;
  deferred[0]({
    sessionId,
    runtimeEpoch,
    items: [{ id: "pi-job:old", kind: "background_job", description: "Old" }],
    jobsAvailable: true,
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
  });
  current = false;
  await start;
  assert.deepEqual(requests, [], "a snapshot invalidated after reading cannot be sent");
  publisher.stop();
});

import { chmod, lstat, mkdir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { piMemoryRpc, PiMemoryEntry, PiMemoryRequest } from "../shared/memory";

type MemoryStore = {
  listSemantic(status: "pending" | "accepted", limit?: number): any[];
  listLessons(
    status: "pending" | "accepted",
    category?: string,
    project?: string,
    limit?: number,
  ): any[];
  searchAcceptedSemantic(query: string, limit?: number): any[];
  searchAccepted(query: string, limit?: number, project?: string): any[];
  setSemanticStatus(key: string, status: "accepted" | "rejected", expectedValue?: string): boolean;
  setLessonStatus(id: string, status: "accepted" | "rejected", expectedRule?: string): boolean;
  getSemantic(key: string): any;
  forgetAcceptedSemantic(key: string, expectedValue: string): boolean;
  forgetAcceptedLesson(id: string, expectedRule: string): boolean;
  reviseSemantic?(key: string, expectedValue: string, value: string): boolean;
  reviseLesson?(id: string, expectedRule: string, rule: string): boolean;
  close(): void;
};
type StoreModule = {
  MemoryStore: new (path: string) => MemoryStore;
  preflightSchemaCompatibility(path: string): void;
};
type StorageModule = { stateDatabasePath(env?: NodeJS.ProcessEnv): string };

const cache = new Map<string, Promise<{ store: MemoryStore; path: string }>>();
const sidecars = ["-wal", "-shm", "-journal"];
const unavailable = (message: string) => ({
  protocol: 1 as const,
  state: "unavailable" as const,
  pending: [],
  facts: [],
  lessons: [],
  message,
});

function databaseOverride(): string | undefined {
  const override = process.env.PASEO_PI_MEMORY_DB_PATH;
  if (override && !isAbsolute(override)) throw new Error("Memory database path must be absolute");
  return override ? resolve(override) : undefined;
}

const packagedStoreModule = "__PASEO_PI_MEMORY_STORE_MODULE__";

function storeModulePath(): string {
  const override = process.env.PASEO_PI_MEMORY_STORE_MODULE;
  if (override && !isAbsolute(override)) {
    throw new Error("Memory store module path must be absolute");
  }
  if (override) return resolve(override);
  if (!isAbsolute(packagedStoreModule)) {
    throw new Error("Configure PASEO_PI_MEMORY_STORE_MODULE to the pinned Pi memory store source");
  }
  return packagedStoreModule;
}

async function privateFile(path: string, create: boolean): Promise<void> {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  try {
    const handle = await open(path, flags);
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || (process.getuid && metadata.uid !== process.getuid())) {
        throw new Error("Memory database file is not private");
      }
      await handle.chmod(0o600);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) throw error;
    try {
      const flags =
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
      const handle = await open(path, flags, 0o600);
      await handle.close();
    } catch (createError) {
      if ((createError as NodeJS.ErrnoException).code !== "EEXIST") throw createError;
      return privateFile(path, false);
    }
  }
}

async function preparePrivateFiles(path: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryStat = await lstat(directory);
  if (
    !directoryStat.isDirectory() ||
    directoryStat.isSymbolicLink() ||
    (process.getuid && directoryStat.uid !== process.getuid())
  ) {
    throw new Error("Memory database directory is not private");
  }
  await chmod(directory, 0o700);
  await privateFile(path, true);
  for (const suffix of sidecars) {
    try {
      await privateFile(`${path}${suffix}`, false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export async function openMemoryStore(
  path: string | undefined = databaseOverride(),
  sourcePath = storeModulePath(),
): Promise<{ store: MemoryStore; path: string }> {
  const moduleUrl = pathToFileURL(sourcePath).href;
  const upstream = (await import(moduleUrl)) as Partial<StoreModule>;
  if (typeof upstream.preflightSchemaCompatibility !== "function") {
    throw new Error("Update the pi-agent-extensions pin for memory schema compatibility support");
  }
  if (typeof upstream.MemoryStore !== "function") {
    throw new Error("The configured Pi memory store does not export MemoryStore");
  }
  const methods = upstream.MemoryStore.prototype as Partial<MemoryStore>;
  if (
    typeof methods.forgetAcceptedSemantic !== "function" ||
    typeof methods.forgetAcceptedLesson !== "function"
  ) {
    throw new Error("Update the pi-agent-extensions pin for atomic memory forget support");
  }
  if (!path) {
    const storagePath = resolve(dirname(sourcePath), "storage.ts");
    const storage = (await import(pathToFileURL(storagePath).href)) as StorageModule;
    path = storage.stateDatabasePath(process.env);
  }
  upstream.preflightSchemaCompatibility(path);
  await preparePrivateFiles(path);
  const store = new upstream.MemoryStore(path);
  return { store, path };
}

async function getStore(): Promise<{ store: MemoryStore; path: string }> {
  const path = databaseOverride();
  const sourcePath = storeModulePath();
  const resolvedPath =
    path ||
    (
      (await import(
        pathToFileURL(resolve(dirname(sourcePath), "storage.ts")).href
      )) as StorageModule
    ).stateDatabasePath(process.env);
  const existing = cache.get(resolvedPath);
  if (existing) return existing;
  const loading = openMemoryStore(resolvedPath, sourcePath).catch((error) => {
    cache.delete(resolvedPath);
    throw error;
  });
  cache.set(resolvedPath, loading);
  return loading;
}

async function ensurePrivateSidecars(path: string): Promise<void> {
  for (const suffix of sidecars) {
    try {
      await privateFile(`${path}${suffix}`, false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function fact(entry: any): PiMemoryEntry {
  return {
    kind: "fact",
    id: `fact:${entry.key}`,
    title: entry.key,
    body: entry.value,
    createdAt: entry.created_at,
    source: entry.source,
  };
}

function lesson(entry: any): PiMemoryEntry {
  return {
    kind: "lesson",
    id: `lesson:${entry.id}`,
    title: entry.rule,
    body: entry.rule,
    createdAt: entry.created_at,
    source: entry.source,
    category: entry.category,
    ...(entry.project ? { project: entry.project } : {}),
  };
}

function parseId(id: string): { kind: "fact" | "lesson"; key: string } {
  if (id.startsWith("fact:") && id.length > 5) return { kind: "fact", key: id.slice(5) };
  if (id.startsWith("lesson:") && id.length > 7) return { kind: "lesson", key: id.slice(7) };
  throw new Error("Invalid memory item. Refresh and retry.");
}

async function validateWorkspace(
  workspaceId: string,
  context: PluginHandlerContext,
): Promise<void> {
  const workspace = await context.paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace) throw new Error("Memory workspace is unavailable. Refresh and retry.");
}

export function createMemoryHandlers(openStore = getStore) {
  async function run<T>(operation: (store: MemoryStore) => T): Promise<T> {
    const { store, path } = await openStore();
    const result = operation(store);
    await ensurePrivateSidecars(path);
    return result;
  }

  async function list() {
    const [pendingFacts, pendingLessons, facts, lessons] = await run((store) => [
      store.listSemantic("pending", 1000).map(fact),
      store.listLessons("pending", undefined, undefined, 1000).map(lesson),
      store.listSemantic("accepted", 1000).map(fact),
      store.listLessons("accepted", undefined, undefined, 1000).map(lesson),
    ]);
    return {
      protocol: 1 as const,
      state: "ready" as const,
      pending: [...pendingFacts, ...pendingLessons].slice(0, 1000),
      facts,
      lessons,
    };
  }

  async function search(query: string) {
    return run((store) => ({
      protocol: 1 as const,
      state: "ready" as const,
      pending: [],
      facts: [],
      lessons: [],
      results: [
        ...store.searchAcceptedSemantic(query, 1000).map(fact),
        ...store.searchAccepted(query, 1000).map(lesson),
      ].slice(0, 1000),
    }));
  }

  async function review(request: Extract<PiMemoryRequest, { kind: "accept" | "reject" }>) {
    const target = parseId(request.id);
    const status = request.kind === "accept" ? "accepted" : "rejected";
    const changed = await run((store) =>
      target.kind === "fact"
        ? store.setSemanticStatus(target.key, status, request.expected)
        : store.setLessonStatus(target.key, status, request.expected),
    );
    if (!changed) throw new Error("Memory changed. Refresh before reviewing.");
    return list();
  }

  async function forget(
    request: Extract<PiMemoryRequest, { kind: "forget" }> & { expected: string },
  ) {
    if (typeof request.expected !== "string") {
      throw new Error("Refresh memory before forgetting this item.");
    }
    const target = parseId(request.id);
    const removed = await run((store) =>
      target.kind === "fact"
        ? store.forgetAcceptedSemantic(target.key, request.expected)
        : store.forgetAcceptedLesson(target.key, request.expected),
    );
    if (!removed) throw new Error("Accepted memory changed. Refresh before forgetting.");
    return list();
  }

  async function edit(request: Extract<PiMemoryRequest, { kind: "edit" }>) {
    const target = parseId(request.id);
    const changed = await run((store) => {
      if (typeof store.reviseSemantic !== "function" || typeof store.reviseLesson !== "function") {
        throw new Error("This Pi memory store can't edit memories. Update pi-agent-extensions.");
      }
      return target.kind === "fact"
        ? store.reviseSemantic(target.key, request.expected, request.value)
        : store.reviseLesson(target.key, request.expected, request.value);
    });
    if (!changed) throw new Error("Memory changed. Refresh before editing.");
    return list();
  }

  return async (input: RpcInput<typeof piMemoryRpc>, context: PluginHandlerContext) => {
    await validateWorkspace(input.workspaceId, context);
    try {
      switch (input.request.kind) {
        case "list":
          return await list();
        case "search":
          return await search(input.request.query);
        case "accept":
        case "reject":
          return await review(input.request);
        case "forget":
          return await forget(input.request);
        case "edit":
          return await edit(input.request);
      }
    } catch (error) {
      if (["accept", "reject", "forget", "edit"].includes(input.request.kind)) throw error;
      const message = error instanceof Error ? error.message : "";
      if (/database schema \d+ is newer than supported schema \d+/i.test(message)) {
        return unavailable(message);
      }
      if (
        message.includes("pi-agent-extensions pin") ||
        message.startsWith("Configure PASEO_PI_MEMORY_STORE_MODULE") ||
        message.startsWith("The configured Pi memory store")
      ) {
        return unavailable(message);
      }
      return unavailable("Pi memory is unavailable. Check the local database and refresh.");
    }
  };
}

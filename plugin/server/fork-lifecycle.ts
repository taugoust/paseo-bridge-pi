import type { PluginServerContext } from "@getpaseo/plugin/server";
import { closeArchivedRuntime, findArchiveRuntimeRecord } from "./fork-runtime.js";
import { archiveManagedRuntime } from "./managed-archive.ts";

type ArchiveServer = Pick<PluginServerContext, "addHook">;
type ArchiveOptions = Parameters<typeof closeArchivedRuntime>[1] & {
  findRuntimeRecord?: typeof findArchiveRuntimeRecord;
};
type Cleanup = (agentId: string) => unknown;

export async function reconcileArchive(agentId: string, options: ArchiveOptions = {}) {
  const record = (options.findRuntimeRecord ?? findArchiveRuntimeRecord)(agentId);
  if (!record) return "unregistered";
  try {
    return (await closeArchivedRuntime(agentId, { ...options, runtimeRecord: record }))
      ? "closed"
      : "stale";
  } catch {
    return "stale";
  }
}

export function registerManagedArchiveHook(
  server: ArchiveServer,
  cleanup: Cleanup = archiveManagedRuntime,
) {
  return server.addHook("agent.archive.before", async ({ agent }) => {
    await cleanup(agent.id);
  });
}

export function registerArchiveHook(server: ArchiveServer, cleanup: Cleanup = reconcileArchive) {
  return server.addHook("agent.archive.after", async ({ agent }) => {
    await cleanup(agent.id);
  });
}

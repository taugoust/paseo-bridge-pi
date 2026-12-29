import type { PluginServerContext } from "@getpaseo/plugin/server";
import { findForkRuntimeRecord, killForkPaneForAgent } from "../../shim/tmux-fork.js";

type ArchiveServer = Pick<PluginServerContext, "addHook">;
type ArchiveOptions = Parameters<typeof killForkPaneForAgent>[1];
type Cleanup = (agentId: string) => unknown;

export async function reconcileForkArchive(agentId: string, options: ArchiveOptions = {}) {
  const record = (options.findRuntimeRecord ?? findForkRuntimeRecord)(agentId);
  if (!record) return "not-fork";
  try {
    return (await killForkPaneForAgent(agentId, { ...options, runtimeRecord: record }))
      ? "killed"
      : "stale";
  } catch {
    return "stale";
  }
}

export function registerForkArchiveHook(
  server: ArchiveServer,
  cleanup: Cleanup = reconcileForkArchive,
) {
  return server.addHook("agent.archive.after", async ({ agent }) => {
    await cleanup(agent.id);
  });
}

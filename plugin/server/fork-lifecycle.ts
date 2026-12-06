import type { PluginServerContext } from "@getpaseo/plugin/server";
import { reconcileForkArchive } from "../../shim/fork-lifecycle.js";

type ArchiveEvent = { agent: { id: string } };
type ArchiveServer = Pick<PluginServerContext, "addHook">;
type Cleanup = (agentId: string) => unknown;

export function registerForkArchiveHook(
  server: ArchiveServer,
  cleanup: Cleanup = reconcileForkArchive,
) {
  return server.addHook("agent.archive.after", async ({ agent }) => {
    cleanup(agent.id);
  });
}

import type { PluginHandlerContext } from "@getpaseo/plugin/server";

/** Include background workers, which still have exact workspace IDs. */
export async function listWorktreeWorkspaces(
  context: PluginHandlerContext,
  projectId: string,
  cursor?: string,
) {
  return context.paseo.workspaces.list({
    filter: { projectId, includeBackground: true },
    page: { limit: 200, cursor },
  });
}

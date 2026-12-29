import { topologyKinds } from "@taugoust/pi-terminal/topology";

type Placement = { projected?: boolean; workspaceId?: string };
const kinds = topologyKinds.join("|");
const projectedWorkspace = new RegExp(`^wks_(?:${kinds})_[a-f0-9]{24}$`);

export function workspaceIdForPlacement(placement: Placement): string {
  if (!projectedWorkspace.test(placement.workspaceId ?? ""))
    throw new Error(
      "Current terminal workspace identity is unavailable. Refusing a topology import without --workspace-id",
    );
  return placement.workspaceId!;
}

export function paseoImportArgs(input: {
  sessionFile: string;
  cwd: string;
  host?: string;
  topology: boolean;
  placement: Placement;
}): string[] {
  return [
    "import",
    "--provider",
    "pi",
    input.sessionFile,
    "--cwd",
    input.cwd,
    "--json",
    ...(input.topology || input.placement.projected
      ? ["--workspace-id", workspaceIdForPlacement(input.placement)]
      : []),
    ...(input.host ? ["--host", input.host] : []),
  ];
}

const workspaceRejection = new RegExp(
  `Import requires an explicit projected [^\\n]*workspaceId|(?:Workspace|Project) not found:\\s*(?:wks|prj)_(?:${kinds})_`,
  "i",
);

/** Workspace rejection happens before import allocation. Do not retry unknown
 * CLI failures or ambiguous successful responses that may already have imported. */
export function retryableWorkspaceImportFailure(code: number | null, output: string): boolean {
  return code !== null && code !== 0 && workspaceRejection.test(output);
}

type ImportedAgentPage = {
  entries: Array<{
    agent: {
      id: string;
      provider: string;
      archivedAt?: string | null;
      persistence?: { nativeHandle?: string | null } | null;
    };
  }>;
  pageInfo: { hasMore: boolean; nextCursor: string | null };
};

/** A failed import may already exist. Resolve it without allocating or guessing by cwd. */
export async function findImportedPiAgent(
  sessionFile: string,
  read: (cursor?: string) => Promise<ImportedAgentPage>,
): Promise<string | undefined> {
  const matches = new Set<string>(),
    cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await read(cursor);
    for (const { agent } of page.entries)
      if (
        agent.provider === "pi" &&
        !agent.archivedAt &&
        agent.persistence?.nativeHandle === sessionFile
      )
        matches.add(agent.id);
    if (!page.pageInfo.hasMore) break;
    const next = page.pageInfo.nextCursor;
    if (!next || cursors.has(next)) throw new Error("Agent inventory is incomplete");
    cursors.add(next);
    cursor = next;
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

export function importRetryDelay(failures: number): number | undefined {
  return failures >= 1 && failures <= 5 ? Math.min(2000 * 2 ** (failures - 1), 30000) : undefined;
}

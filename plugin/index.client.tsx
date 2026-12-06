import type { PluginClientContext } from "@getpaseo/plugin/client";
import { retainContribution } from "./client/agent-directory";
import { contributeClient } from "./client/main";
import { contributeHarness } from "./client/harness";
import { contributeBtw } from "./client/btw";
import { contributeWorkflows } from "./client/workflows";
import { MemoryPanel } from "./client/memory-panel";

export default function contribute(client: PluginClientContext) {
  return retainContribution(client, "bridge", () => register(client));
}

function register(client: PluginClientContext) {
  const stops: (() => void)[] = [];
  const cleanup = () => {
    for (const stop of stops.splice(0).reverse()) stop();
  };
  try {
    stops.push(contributeClient(client));
    stops.push(contributeHarness(client));
    stops.push(contributeBtw(client));
    stops.push(contributeWorkflows(client));
    stops.push(
      client.addWorkspacePanel({
        id: "pi-memory",
        title: "Memory",
        icon: "BookOpen",
        locations: ["workspace", "explorer"],
        Component: MemoryPanel,
      }),
    );
    stops.push(
      client.addCommandCenterItem({
        id: "open-pi-memory",
        title: "Open Pi memory",
        icon: "BookOpen",
        keywords: ["memory", "facts", "lessons", "review"],
        context: "workspace",
        onSelect({ openPanel }) {
          openPanel("pi-memory");
        },
      }),
    );
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

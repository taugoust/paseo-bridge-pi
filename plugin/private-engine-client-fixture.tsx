// Test-only registration adapter for historical private-engine drivers.
// Production registration/refresh is checked separately against index.client.tsx.
// These are the actual components embedded by Work, not copies or fake engines.
import { BtwPanel, contributeBtw } from "./client/btw";
import { WorkflowsPanel, WorktreesPanel } from "./client/workflows";
export { workflowOwnerQuery } from "./client/workflow-controller";

export default function contribute(client: any) {
  const removeBtw = client.addWorkspacePanel({
    id: "pi-btw",
    Component: (props: any) => <BtwPanel {...props} layout={{ platform: "web", compact: false }} />,
  });
  const removeWorkflows = client.addWorkspacePanel({
    id: "pi-workflows",
    Component: (props: any) => (
      <>
        <WorkflowsPanel {...props} layout={{ platform: "web", compact: false }} />
        <WorktreesPanel {...props} layout={{ platform: "web", compact: false }} />
      </>
    ),
  });
  const workflowPill = client.addComposerPill({ id: "pi-workflows" });
  const stopBtw = contributeBtw(client);
  return () => {
    stopBtw();
    workflowPill.remove();
    removeBtw();
    removeWorkflows();
  };
}

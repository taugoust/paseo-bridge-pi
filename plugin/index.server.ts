import type { PluginServerContext } from "@getpaseo/plugin/server";
import { workSourceSettings } from "./shared/work-source";
import { registerIndependentAgents } from "./server/independent-agents";
import { registerCacheUsage } from "./server/cache-usage";
import { registerSessionAccountUsage } from "./server/session-account-usage";
import { createHandlers, readOperatorDescriptor } from "./server/operator";
import { permissionGateSetRpc, permissionGateStatusRpc } from "./shared/permission-gate";
import { createExistingChildRouteHandler } from "./server/existing-child-route";
import {
  harnessJobsListRpc,
  harnessJobsOutputRpc,
  harnessSubagentsListRpc,
  harnessSubagentReportRpc,
  harnessSubagentConversationRpc,
  harnessSubagentRouteRpc,
  harnessStatusRpc,
} from "./shared/harness-readonly";
import { observabilitySnapshotRpc } from "./shared/observability";
import { createHarnessReadOnlyHandlers } from "./server/harness-readonly";
import { createForegroundTasksHandlers } from "./server/foreground-tasks";
import { foregroundTasksRpc, foregroundTasksStatusRpc } from "./shared/foreground-tasks";
import { createAccountControlsHandlers } from "./server/account-controls";
import { createBtwHandlers } from "./server/btw";
import { createWorkflowsHandlers } from "./server/workflows";
import { workflowsStatusRpc, workflowsControlRpc, workflowsReviewRpc } from "./shared/workflows";
import { btwStatusRpc, btwControlRpc } from "./shared/btw";
import { accountControlsStatusRpc, accountControlsSwitchRpc } from "./shared/account-controls";
import { piMemoryRpc } from "./shared/memory";
import { createMemoryHandlers } from "./server/memory";
import { registerForkArchiveHook } from "./server/fork-lifecycle";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(workSourceSettings);
  registerCacheUsage(server);
  registerSessionAccountUsage(server);
  const handlers = createHandlers(readOperatorDescriptor);
  server.handle(permissionGateStatusRpc, handlers.status);
  server.handle(permissionGateSetRpc, handlers.set);
  const readonly = createHarnessReadOnlyHandlers();
  server.handle(harnessStatusRpc, readonly.status);
  server.handle(observabilitySnapshotRpc, readonly.observability);
  server.handle(harnessJobsListRpc, readonly.jobsList);
  server.handle(harnessJobsOutputRpc, readonly.jobsOutput);
  server.handle(harnessSubagentsListRpc, readonly.subagentsList);
  server.handle(harnessSubagentReportRpc, readonly.subagentReport);
  server.handle(harnessSubagentConversationRpc, readonly.subagentConversation);
  server.handle(harnessSubagentRouteRpc, createExistingChildRouteHandler());
  const foregroundTasks = createForegroundTasksHandlers();
  server.handle(foregroundTasksStatusRpc, foregroundTasks.status);
  server.handle(foregroundTasksRpc, foregroundTasks.control);
  const workflows = createWorkflowsHandlers();
  server.handle(workflowsStatusRpc, workflows.status);
  server.handle(workflowsControlRpc, workflows.control);
  server.handle(workflowsReviewRpc, workflows.review);
  const btw = createBtwHandlers();
  server.handle(btwStatusRpc, btw.status);
  server.handle(btwControlRpc, btw.control);
  const accountControls = createAccountControlsHandlers();
  server.handle(accountControlsStatusRpc, accountControls.status);
  server.handle(accountControlsSwitchRpc, accountControls.switch);
  server.handle(piMemoryRpc, createMemoryHandlers());
  const cleanups = [registerIndependentAgents(server), registerForkArchiveHook(server)];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

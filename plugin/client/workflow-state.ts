export type WorkflowLastGood<T> = {
  sourceKey: string;
  binding: string;
  value: T;
};

export function workflowStatusView<T>(input: {
  sourceKey: string;
  binding?: string;
  lastGood?: WorkflowLastGood<T>;
  refreshFailed: boolean;
  pending: boolean;
  actionFailed: boolean;
}) {
  const value =
    input.lastGood?.sourceKey === input.sourceKey && input.lastGood.binding === input.binding
      ? input.lastGood.value
      : undefined;
  return {
    value,
    showConnectionError: input.refreshFailed && value === undefined,
    locked: value === undefined || input.refreshFailed || input.pending || input.actionFailed,
  };
}

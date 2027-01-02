export type SecurityModeV1 = { id: string; label: string; description?: string };
export function permissionModeId(enabled: boolean): "pi-prompts-on" | "pi-prompts-off";
export function handleSecurityModeRequest(
  command: unknown,
  dependencies: {
    context(): any;
    transport(): any;
    service(): any;
    accessService(): any;
  },
):
  | { success: false; error: string }
  | {
      success: true;
      data: {
        sessionId: string;
        runtimeEpoch: string;
        modeId: string;
        availableModes: readonly SecurityModeV1[];
      };
    };

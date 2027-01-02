const MODE_IDS = Object.freeze({ ask: "pi-prompts-on", full: "pi-prompts-off" });
const PERMISSION_MODES = Object.freeze([
  Object.freeze({ id: MODE_IDS.ask, label: "Dangerous ask" }),
  Object.freeze({ id: MODE_IDS.full, label: "Full access" }),
]);
const GET_KEYS = "id,type";
const SET_KEYS = [
  "enabled,id,runtimeEpoch,sessionId,type",
  "id,modeId,runtimeEpoch,sessionId,type",
];

export function permissionModeId(enabled) {
  if (typeof enabled !== "boolean") return null;
  return enabled ? MODE_IDS.ask : MODE_IDS.full;
}

/** The AgentSH access operator (full AgentSH sessions) wins over the permission gate (pi-unsafe). */
export function handleSecurityModeRequest(command, { context, transport, service, accessService }) {
  const fail = (error) => ({ success: false, error });
  if (
    !command ||
    typeof command !== "object" ||
    Array.isArray(command) ||
    (command.type !== "get_security_mode" && command.type !== "set_security_mode")
  )
    return fail("Invalid security-mode request");
  const keys = Object.keys(command).sort().join(",");
  if (
    (command.type === "get_security_mode" ? keys !== GET_KEYS : !SET_KEYS.includes(keys)) ||
    typeof command.id !== "string" ||
    !/^[a-zA-Z0-9._:-]{1,128}$/.test(command.id)
  )
    return fail("Invalid security-mode request");
  const ctx = context();
  const activeTransport = transport();
  const access = accessService();
  const operator = access ?? service();
  const label = access ? "AgentSH access" : "Permission-gate";
  if (
    !ctx ||
    !activeTransport?.connected ||
    operator?.version !== 1 ||
    typeof operator.status !== "function" ||
    typeof operator.applyMode !== "function"
  ) {
    return fail(`${label} operator unavailable`);
  }
  const sessionId = ctx.sessionManager.getSessionId();
  const runtimeEpoch = activeTransport.operatorEpoch;
  const setting = command.type === "set_security_mode";
  if (
    setting &&
    (("enabled" in command
      ? typeof command.enabled !== "boolean" || access
      : typeof command.modeId !== "string") ||
      command.sessionId !== sessionId ||
      command.runtimeEpoch !== runtimeEpoch)
  ) {
    return fail("Security-mode identity is stale or invalid");
  }
  const requested = "enabled" in command ? permissionModeId(command.enabled) : command.modeId;
  try {
    const availableModes = access ? access.modes : PERMISSION_MODES;
    const known = (modeId) => availableModes.some((mode) => mode.id === modeId);
    if (setting) {
      if (!known(requested)) throw new Error(`Unknown security mode: ${requested}`);
      operator.applyMode(sessionId, access ? requested : requested === MODE_IDS.ask);
    }
    const mode = operator.status(sessionId);
    const modeId = access ? mode?.modeId : permissionModeId(mode?.enabled);
    if (mode?.sessionId !== sessionId || !known(modeId) || (setting && modeId !== requested)) {
      throw new Error(`${label} status unavailable or mode change did not take effect`);
    }
    if (
      transport() !== activeTransport ||
      !activeTransport.connected ||
      context() !== ctx ||
      activeTransport.operatorEpoch !== runtimeEpoch ||
      ctx.sessionManager.getSessionId() !== sessionId ||
      (accessService() ?? service()) !== operator
    )
      throw new Error("Security-mode identity changed during request");
    return { success: true, data: { sessionId, runtimeEpoch, modeId, availableModes } };
  } catch (error) {
    return fail(
      error instanceof Error
        ? error.message.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").slice(0, 300)
        : "Security-mode request failed",
    );
  }
}

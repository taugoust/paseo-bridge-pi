import * as net from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  decodePermissionGateOperatorFrame,
  handlePermissionGateOperatorRequest,
  permissionGateOperatorSocketPath,
  type PermissionGateOperatorIdentityV1,
} from "./permission-gate-operator.js";
import {
  decodeForegroundTasksFrame,
  foregroundTasksCapability,
  foregroundTasksSocketPath,
  validateForegroundTasksEnvelope,
  type ForegroundTasksAuthIdentityV1,
} from "./foreground-task-operator.js";
import {
  accountControlsCapability,
  accountControlsSocketPath,
  validateAccountControlsEnvelope,
} from "./account-controls-operator.js";

import { createBtwEndpoint, type BtwIdentity } from "./btw-operator.js";
import { ENDPOINT_DRAIN_MS, retireEndpoint, retireServer } from "./endpoint-retirement.js";

type Callbacks = {
  workflowsIdentity?(): BtwIdentity | undefined;
  workflows?(request: unknown): Promise<unknown>;
  subagentRoutingIdentity?(): BtwIdentity | undefined;
  subagentRouting?(request: unknown): Promise<unknown>;
  btwIdentity?(): BtwIdentity | undefined;
  btw?(request: unknown): Promise<unknown>;
  command(value: any): Promise<void>;
  forkSnapshot?(): unknown;
  attached(): void;
  detached(): void;
  error(error: unknown): void;
  permissionGateOperator?(): PermissionGateOperatorIdentityV1 | undefined;
  harnessReadOnly?(request: unknown): Promise<unknown>;
  foregroundTasksIdentity?(): ForegroundTasksAuthIdentityV1 | undefined;
  foregroundTasks?(request: unknown): Promise<unknown>;
  accountControlsIdentity?():
    | {
        agentId: string;
        sessionId: string;
        runtimeEpoch: string;
        serviceEpoch: string;
        capability: string;
      }
    | undefined;
  accountControls?(request: unknown): Promise<unknown>;
};

/** Socket ownership is independent of the replaceable extension context. */
export class BridgeTransport {
  private server: net.Server | null = null;
  private snapshotServer: net.Server | null = null;
  private operatorServer: net.Server | null = null;
  private operatorSockets = new Set<net.Socket>();
  private readonlyServer: net.Server | null = null;
  private readonlyEndpointVersion = 2;
  get harnessReadOnlySocketPath(): string {
    return `${this.pipePath}.harness-readonly-v2`;
  }
  private readonlySockets = new Set<net.Socket>();
  private foregroundTasksServer: net.Server | null = null;
  private foregroundTasksSockets = new Set<net.Socket>();
  private workflowsEndpoint?: ReturnType<typeof createBtwEndpoint>;
  private subagentRoutingEndpoint?: ReturnType<typeof createBtwEndpoint>;
  private _subagentRoutingCapability?: string;
  get subagentRoutingCapability(): string {
    return (this._subagentRoutingCapability ??= randomBytes(32).toString("hex"));
  }
  private _workflowsCapability?: string;
  get workflowsCapability(): string {
    return (this._workflowsCapability ??= randomBytes(32).toString("hex"));
  }
  private btwEndpoint?: ReturnType<typeof createBtwEndpoint>;
  private _btwCapability?: string;
  get btwCapability(): string {
    return (this._btwCapability ??= randomBytes(32).toString("hex"));
  }
  private accountControlsServer: net.Server | null = null;
  private accountControlsSockets = new Set<net.Socket>();
  private client: net.Socket | null = null;
  private callbacks?: Callbacks;
  private closed = false;

  readonly sessionFile: string;
  readonly pipePath: string;
  /** Local-trust runtime capability; not a boundary against same-UID code. */
  private _operatorCapability?: string;
  private _operatorEpoch?: string;
  get operatorCapability(): string {
    return (this._operatorCapability ??= randomBytes(32).toString("hex"));
  }
  get operatorEpoch(): string {
    return (this._operatorEpoch ??= randomUUID());
  }
  get harnessReadOnlyCapability(): string {
    return (this._harnessReadOnlyCapability ??= randomBytes(32).toString("hex"));
  }
  private _harnessReadOnlyCapability?: string;
  private _foregroundTasksCapability?: string;
  get foregroundTasksCapability(): string {
    return (this._foregroundTasksCapability ??= foregroundTasksCapability());
  }
  private _accountControlsCapability?: string;
  get accountControlsCapability(): string {
    return (this._accountControlsCapability ??= accountControlsCapability());
  }
  rotateOperatorEpoch(): void {
    this._operatorEpoch = randomUUID();
    this._workflowsCapability = randomBytes(32).toString("hex");
    this._btwCapability = randomBytes(32).toString("hex");
    this._harnessReadOnlyCapability = randomBytes(32).toString("hex");
    this._foregroundTasksCapability = foregroundTasksCapability();
    this._accountControlsCapability = accountControlsCapability();
    this._subagentRoutingCapability = randomBytes(32).toString("hex");
  }

  constructor(sessionFile: string, pipePath: string) {
    this.sessionFile = sessionFile;
    this.pipePath = pipePath;
  }

  get connected(): boolean {
    return Boolean(this.client && !this.client.destroyed);
  }

  bind(callbacks: Callbacks): void {
    this.rotateOperatorEpoch();
    this.callbacks = callbacks;
    if (this.server) {
      this.ensureForkSnapshotEndpoint();
      this.ensureOperatorEndpoint();
      this.ensureReadonlyEndpoint();
      this.ensureForegroundTasksEndpoint();
      this.ensureAccountControlsEndpoint();
    }
    if (this.connected) callbacks.attached();
  }

  suspend(): void {
    this.callbacks = undefined;
  }

  start(): void {
    if (process.platform !== "win32") {
      fs.mkdirSync(path.dirname(this.pipePath), { recursive: true, mode: 0o700 });
      try {
        fs.unlinkSync(this.pipePath);
      } catch {}
    }
    this.ensureForkSnapshotEndpoint();
    this.ensureOperatorEndpoint();
    this.ensureReadonlyEndpoint();
    this.ensureForegroundTasksEndpoint();
    this.ensureAccountControlsEndpoint();
    this.server = net.createServer((socket) => this.attach(socket));
    this.server.on("error", (error) => this.callbacks?.error(error));
    this.server.listen(this.pipePath, () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(this.pipePath, 0o600);
        } catch {}
      }
    });
  }

  private ensureOperatorEndpoint(): void {
    // A retained transport may predate this endpoint. Prototype replacement
    // during /reload does not run the new constructor/field initializers.
    this.operatorSockets ??= new Set<net.Socket>();
    if (this.operatorServer || this.closed) return;
    const operatorPath = permissionGateOperatorSocketPath(this.pipePath);
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(operatorPath);
      } catch {}
    }
    this.operatorServer = net.createServer((socket) => {
      if (this.operatorSockets.size >= 16 || this.closed) {
        socket.destroy();
        return;
      }
      this.operatorSockets.add(socket);
      socket.on("close", () => this.operatorSockets.delete(socket));
      socket.on("error", (error) => this.callbacks?.error(error));
      socket.setTimeout(5_000, () => socket.destroy());
      let buffer = Buffer.alloc(0);
      let received = false;
      socket.on("data", (chunk: Buffer) => {
        if (received || buffer.length + chunk.length > 4097) {
          socket.destroy();
          return;
        }
        buffer = Buffer.concat([buffer, chunk]);
        const newline = buffer.indexOf(0x0a);
        if (newline < 0) return;
        received = true;
        if (newline === 0 || newline > 4096 || newline !== buffer.length - 1) {
          socket.destroy();
          return;
        }
        let response: Record<string, unknown>;
        try {
          const request = decodePermissionGateOperatorFrame(buffer.subarray(0, newline));
          const identity = this.callbacks?.permissionGateOperator?.();
          response = identity
            ? handlePermissionGateOperatorRequest(request, identity)
            : {
                v: 1,
                type: "permission_gate_mode",
                id: null,
                success: false,
                error: "Permission-gate operator unavailable",
              };
        } catch (error) {
          response = {
            v: 1,
            type: "permission_gate_mode",
            id: null,
            success: false,
            error:
              error instanceof Error
                ? error.message.slice(0, 500)
                : "Invalid permission-gate operator frame",
          };
        }
        socket.end(`${JSON.stringify(response)}\n`);
      });
    });
    this.operatorServer.on("error", (error) => this.callbacks?.error(error));
    this.operatorServer.listen(operatorPath, () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(operatorPath, 0o600);
        } catch {}
      }
    });
  }

  private ensureReadonlyEndpoint(): void {
    this.readonlySockets ??= new Set<net.Socket>();
    if (this.readonlyServer || this.closed) return;
    const socketPath = this.harnessReadOnlySocketPath;
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(socketPath);
      } catch {}
    }
    this.readonlyServer = net.createServer((socket) => this.handleReadonlyConnection(socket));
    this.readonlyServer.on("error", (error) => this.callbacks?.error(error));
    const makePrivate = () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {}
      }
    };
    this.readonlyServer.listen(socketPath, makePrivate);
    // Bun can create the socket synchronously without invoking Node's listen
    // callback. Restrict it before publishing a descriptor on either runtime.
    makePrivate();
  }

  /** Take over a transport retained from the module loaded before /reload.
   * Only the Paseo controller connection survives, with its listeners moved to
   * this module. Every endpoint server still runs the old module's connection
   * callbacks (Bun even keeps createServer's original accept callback), so each
   * one is retired and bind() starts a new one from this module. Retirement is
   * awaited so an old close and unlink cannot race the new listener. */
  async adoptAfterReload(drainMs = ENDPOINT_DRAIN_MS): Promise<void> {
    this.rewireController();
    this.readonlyEndpointVersion = 2;
    const retiring = [
      retireServer(this.snapshotServer, undefined, drainMs),
      retireServer(this.operatorServer, () => this.operatorSockets, drainMs),
      // Observation requests are cheap to repeat. Do not hold the reload for them.
      retireServer(this.readonlyServer, () => this.readonlySockets, 0),
      retireServer(this.foregroundTasksServer, () => this.foregroundTasksSockets, drainMs),
      retireServer(this.accountControlsServer, () => this.accountControlsSockets, drainMs),
      retireEndpoint(this.btwEndpoint, drainMs),
      retireEndpoint(this.workflowsEndpoint, drainMs),
      retireEndpoint(this.subagentRoutingEndpoint, drainMs),
    ];
    this.snapshotServer = null;
    this.operatorServer = null;
    this.readonlyServer = null;
    this.foregroundTasksServer = null;
    this.accountControlsServer = null;
    this.btwEndpoint = undefined;
    this.workflowsEndpoint = undefined;
    this.subagentRoutingEndpoint = undefined;
    await Promise.all(retiring);
    // Sockets of retired servers must not count against the new servers' limits.
    for (const sockets of [
      this.operatorSockets,
      this.readonlySockets,
      this.foregroundTasksSockets,
      this.accountControlsSockets,
    ])
      sockets?.clear();
  }

  /** Move the live controller connection onto this module's listeners. */
  private rewireController(): void {
    const socket = this.client;
    if (!socket || socket.destroyed) return;
    // Listeners are replaced synchronously, so no data or error event is missed.
    socket.removeAllListeners("data");
    socket.removeAllListeners("error");
    socket.removeAllListeners("close");
    this.wireController(socket);
  }

  private handleReadonlyConnection(socket: net.Socket): void {
    if (this.readonlySockets.size >= 16 || this.closed) {
      socket.destroy();
      return;
    }
    this.readonlySockets.add(socket);
    socket.on("close", () => this.readonlySockets.delete(socket));
    socket.on("error", (error) => this.callbacks?.error(error));
    socket.setTimeout(5000, () => socket.destroy());
    let buffer = Buffer.alloc(0);
    let received = false;
    socket.on("data", (chunk: Buffer) => {
      if (received || buffer.length + chunk.length > 8192) {
        socket.destroy();
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      received = true;
      if (!newline || newline !== buffer.length - 1) {
        socket.destroy();
        return;
      }
      void (async () => {
        let response: Record<string, unknown>;
        let requestId: string | null = null;
        let requestAgentId: string | null = null;
        let requestSessionId: string | null = null;
        let requestRuntimeEpoch: string | null = null;
        let responseLimit = 64 * 1024;
        try {
          const request = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, newline)),
          );
          const cb = this.callbacks?.harnessReadOnly;
          if (
            !request ||
            typeof request !== "object" ||
            request.v !== 1 ||
            request.type !== "harness_readonly" ||
            typeof request.id !== "string" ||
            !/^[a-zA-Z0-9._:-]{1,128}$/.test(request.id) ||
            Object.keys(request).sort().join(",") !==
              "agentId,capability,id,method,payload,runtimeEpoch,sessionId,type,v" ||
            typeof request.capability !== "string" ||
            !/^[a-f0-9]{64}$/.test(request.capability) ||
            typeof request.agentId !== "string" ||
            typeof request.sessionId !== "string" ||
            typeof request.runtimeEpoch !== "string" ||
            typeof request.method !== "string" ||
            !cb
          )
            throw new Error("Invalid or unavailable read-only request");
          requestId = request.id;
          requestAgentId = request.agentId;
          requestSessionId = request.sessionId;
          requestRuntimeEpoch = request.runtimeEpoch;
          if (request.method === "subagents.conversation") responseLimit = 768 * 1024;
          const data = await cb(request);
          response = {
            v: 1,
            type: "harness_readonly",
            id: request.id,
            success: true,
            agentId: request.agentId,
            sessionId: request.sessionId,
            runtimeEpoch: request.runtimeEpoch,
            data,
          };
        } catch (error) {
          response = {
            v: 1,
            type: "harness_readonly",
            id: requestId,
            success: false,
            error:
              error instanceof Error
                ? error.message.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").slice(0, 300)
                : "Invalid read-only request",
          };
          if (requestAgentId && requestSessionId && requestRuntimeEpoch)
            Object.assign(response, {
              agentId: requestAgentId,
              sessionId: requestSessionId,
              runtimeEpoch: requestRuntimeEpoch,
            });
        }
        const frame = `${JSON.stringify(response)}\n`;
        if (Buffer.byteLength(frame) > responseLimit)
          socket.end(
            `${JSON.stringify({
              v: 1,
              type: "harness_readonly",
              id: requestId,
              success: false,
              ...(requestAgentId && requestSessionId && requestRuntimeEpoch
                ? {
                    agentId: requestAgentId,
                    sessionId: requestSessionId,
                    runtimeEpoch: requestRuntimeEpoch,
                  }
                : {}),
              error: "Oversized read-only result",
            })}\n`,
          );
        else socket.end(frame);
      })().catch(() => socket.destroy());
    });
  }

  private ensureForegroundTasksEndpoint(): void {
    this.foregroundTasksSockets ??= new Set<net.Socket>();
    if (this.foregroundTasksServer || this.closed) return;
    const socketPath = foregroundTasksSocketPath(this.pipePath);
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(socketPath);
      } catch {}
    }
    this.foregroundTasksServer = net.createServer((socket) => {
      if (this.foregroundTasksSockets.size >= 16 || this.closed) {
        socket.destroy();
        return;
      }
      this.foregroundTasksSockets.add(socket);
      socket.on("close", () => this.foregroundTasksSockets.delete(socket));
      socket.on("error", (error) => this.callbacks?.error(error));
      socket.setTimeout(15_000, () => socket.destroy());
      let buffer = Buffer.alloc(0),
        received = false;
      socket.on("data", (chunk: Buffer) => {
        if (received || buffer.length + chunk.length > 512 * 1024 + 1) {
          socket.destroy();
          return;
        }
        buffer = Buffer.concat([buffer, chunk]);
        const newline = buffer.indexOf(10);
        if (newline < 0) return;
        received = true;
        if (!newline || newline !== buffer.length - 1) {
          socket.destroy();
          return;
        }
        void (async () => {
          let request: any, identity: ReturnType<NonNullable<Callbacks["foregroundTasksIdentity"]>>;
          try {
            request = decodeForegroundTasksFrame(buffer.subarray(0, newline));
            identity = this.callbacks?.foregroundTasksIdentity?.();
            const execute = this.callbacks?.foregroundTasks;
            if (!identity || !execute || !validateForegroundTasksEnvelope(request, identity))
              throw new Error("Foreground-task authentication failed");
            const data = await execute(request.request);
            const current = this.callbacks?.foregroundTasksIdentity?.();
            if (
              this.closed ||
              (current !== identity &&
                (!current ||
                  current.agentId !== identity.agentId ||
                  current.sessionId !== identity.sessionId ||
                  current.runtimeEpoch !== identity.runtimeEpoch ||
                  current.capability !== identity.capability ||
                  current.service !== identity.service))
            ) {
              throw new Error("Foreground-task session changed during request");
            }
            const response = {
              v: 1,
              type: "foreground_tasks",
              id: request.id,
              success: true,
              agentId: identity.agentId,
              sessionId: identity.sessionId,
              runtimeEpoch: identity.runtimeEpoch,
              data,
            };
            const frame = `${JSON.stringify(response)}\n`;
            if (Buffer.byteLength(frame) > 256 * 1024)
              throw new Error("Oversized foreground-task response");
            socket.end(frame);
          } catch (error) {
            const frame = `${JSON.stringify({
              v: 1,
              type: "foreground_tasks",
              id: typeof request?.id === "string" ? request.id : null,
              success: false,
              ...(identity
                ? {
                    agentId: identity.agentId,
                    sessionId: identity.sessionId,
                    runtimeEpoch: identity.runtimeEpoch,
                  }
                : {}),
              error:
                error instanceof Error
                  ? error.message.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").slice(0, 300)
                  : "Foreground-task request failed",
            })}\n`;
            socket.end(
              Buffer.byteLength(frame) <= 4096
                ? frame
                : '{"v":1,"type":"foreground_tasks","id":null,"success":false,"error":"Foreground-task request failed"}\n',
            );
          }
        })().catch(() => socket.destroy());
      });
    });
    this.foregroundTasksServer.on("error", (error) => this.callbacks?.error(error));
    this.foregroundTasksServer.listen(socketPath, () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {}
      }
    });
  }

  /** Relays Paseo's subagent provider requests to Pi on the generic btw endpoint. */
  private ensureSubagentRoutingEndpoint(): void {
    if (this.closed || this.subagentRoutingEndpoint) return;
    const callbacks = () => ({
      btwIdentity: () => this.callbacks?.subagentRoutingIdentity?.(),
      btw: async (request: unknown) => {
        const run = this.callbacks?.subagentRouting;
        if (!run) throw new Error("Subagent routing unavailable");
        return run(request);
      },
      error: (error: Error) => this.callbacks?.error(error),
    });
    this.subagentRoutingEndpoint = createBtwEndpoint(
      this.pipePath,
      callbacks,
      "subagent_routing",
      ".subagent-routing",
    );
  }

  private ensureAccountControlsEndpoint(): void {
    if (!this.closed && !this.btwEndpoint)
      this.btwEndpoint = createBtwEndpoint(this.pipePath, () => this.callbacks);
    if (!this.closed && !this.workflowsEndpoint)
      this.workflowsEndpoint = createBtwEndpoint(
        this.pipePath,
        () => ({
          btwIdentity: () => this.callbacks?.workflowsIdentity?.(),
          btw: async (request) => {
            if (!this.callbacks?.workflows) throw new Error("Workflows unavailable");
            return this.callbacks.workflows(request);
          },
          error: (error) => this.callbacks?.error(error),
        }),
        "workflows",
        ".workflows",
      );
    this.ensureSubagentRoutingEndpoint();
    this.accountControlsSockets ??= new Set<net.Socket>();
    if (this.accountControlsServer || this.closed) return;
    const socketPath = accountControlsSocketPath(this.pipePath);
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(socketPath);
      } catch {}
    }
    this.accountControlsServer = net.createServer((socket) => {
      if (this.accountControlsSockets.size >= 8 || this.closed) {
        socket.destroy();
        return;
      }
      this.accountControlsSockets.add(socket);
      socket.on("close", () => this.accountControlsSockets.delete(socket));
      socket.on("error", (error) => this.callbacks?.error(error));
      socket.setTimeout(10_000, () => socket.destroy());
      let buffer = Buffer.alloc(0);
      let received = false;
      socket.on("data", (chunk: Buffer) => {
        if (received || buffer.length + chunk.length > 32 * 1024) {
          socket.destroy();
          return;
        }
        buffer = Buffer.concat([buffer, chunk]);
        const newline = buffer.indexOf(0x0a);
        if (newline < 0) return;
        received = true;
        const id = "invalid";
        void (async () => {
          let requestId = id,
            response: any;
          try {
            const frame = JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, newline)),
            );
            requestId = frame?.id ?? id;
            const identity = this.callbacks?.accountControlsIdentity?.();
            const execute = this.callbacks?.accountControls;
            if (
              newline !== buffer.length - 1 ||
              !identity ||
              !execute ||
              !validateAccountControlsEnvelope(frame, identity)
            )
              throw new Error("Account-controls authentication failed");
            const data = await execute(frame.request);
            const current = this.callbacks?.accountControlsIdentity?.();
            if (
              !current ||
              current.agentId !== identity.agentId ||
              current.sessionId !== identity.sessionId ||
              current.runtimeEpoch !== identity.runtimeEpoch ||
              current.serviceEpoch !== identity.serviceEpoch ||
              current.capability !== identity.capability
            )
              throw new Error("Account-controls identity changed during request");
            response = {
              v: 1,
              type: "account_controls",
              id: requestId,
              success: true,
              agentId: identity.agentId,
              sessionId: identity.sessionId,
              runtimeEpoch: identity.runtimeEpoch,
              serviceEpoch: identity.serviceEpoch,
              data,
            };
          } catch (error) {
            response = {
              v: 1,
              type: "account_controls",
              id: requestId,
              success: false,
              error:
                error instanceof Error
                  ? error.message.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").slice(0, 250)
                  : "Account-controls request failed",
            };
          }
          const output = `${JSON.stringify(response)}\n`;
          if (socket.destroyed || !socket.writable) return;
          if (Buffer.byteLength(output) <= 128 * 1024) socket.end(output);
          else
            socket.end(
              `${JSON.stringify({ v: 1, type: "account_controls", id: requestId, success: false, error: "Oversized account-controls response" })}\n`,
            );
        })();
      });
    });
    this.accountControlsServer.on("error", (error) => this.callbacks?.error(error));
    this.accountControlsServer.listen(socketPath, () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {}
      }
    });
  }

  private ensureForkSnapshotEndpoint(): void {
    if (this.snapshotServer || this.closed) return;
    // A separate read-only endpoint never takes over Paseo's controller socket.
    const snapshotPath = `${this.pipePath}.fork`;
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(snapshotPath);
      } catch {}
    }
    this.snapshotServer = net.createServer((socket) => {
      socket.on("error", (error) => this.callbacks?.error(error));
      let response;
      try {
        if (!this.callbacks?.forkSnapshot)
          throw new Error("Native fork snapshot unavailable. Retry after bridge update");
        response = {
          type: "response",
          id: "fork-snapshot",
          success: true,
          data: this.callbacks.forkSnapshot(),
        };
      } catch (error) {
        response = { type: "response", id: "fork-snapshot", success: false, error: String(error) };
      }
      socket.end(`${JSON.stringify(response)}\n`);
    });
    this.snapshotServer.on("error", (error) => this.callbacks?.error(error));
    this.snapshotServer.listen(snapshotPath, () => {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(snapshotPath, 0o600);
        } catch {}
      }
    });
  }

  send(value: unknown): void {
    if (!this.connected) return;
    try {
      this.client!.write(`${JSON.stringify(value)}\n`);
    } catch (error) {
      this.callbacks?.error(error);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.suspend();
    this.client?.destroy();
    this.client = null;
    this.server?.close();
    this.server = null;
    this.snapshotServer?.close();
    this.snapshotServer = null;
    this.operatorServer?.close();
    this.operatorServer = null;
    this.readonlyServer?.close();
    this.readonlyServer = null;
    this.foregroundTasksServer?.close();
    this.foregroundTasksServer = null;
    this.workflowsEndpoint?.close();
    this.workflowsEndpoint = undefined;
    this.subagentRoutingEndpoint?.close();
    this.subagentRoutingEndpoint = undefined;
    this.btwEndpoint?.close();
    this.btwEndpoint = undefined;
    this.accountControlsServer?.close();
    this.accountControlsServer = null;
    for (const socket of this.accountControlsSockets ?? []) socket.destroy();
    this.accountControlsSockets?.clear();
    for (const socket of this.foregroundTasksSockets ?? []) socket.destroy();
    this.foregroundTasksSockets?.clear();
    for (const socket of this.operatorSockets ?? []) socket.destroy();
    this.operatorSockets?.clear();
    for (const socket of this.readonlySockets ?? []) socket.destroy();
    this.readonlySockets?.clear();
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(this.pipePath);
      } catch {}
      try {
        fs.unlinkSync(`${this.pipePath}.fork`);
      } catch {}
      try {
        fs.unlinkSync(permissionGateOperatorSocketPath(this.pipePath));
      } catch {}
      try {
        fs.unlinkSync(`${this.pipePath}.harness-readonly`);
      } catch {}
      try {
        fs.unlinkSync(foregroundTasksSocketPath(this.pipePath));
      } catch {}
      try {
        fs.unlinkSync(accountControlsSocketPath(this.pipePath));
      } catch {}
    }
  }

  private attach(socket: net.Socket): void {
    if (this.closed || this.client) {
      // Always own errors, including rejected secondary controllers.
      socket.on("error", (error) => this.callbacks?.error(error));
      socket.end(
        `${JSON.stringify({
          type: "response",
          id: null,
          command: "connect",
          success: false,
          error: "pi-paseo-bridge: another controller is already attached to this session",
        })}\n`,
      );
      return;
    }
    this.client = socket;
    socket.setNoDelay(true);
    this.wireController(socket);
    this.callbacks?.attached();
  }

  private wireController(socket: net.Socket): void {
    const detach = () => {
      if (this.client !== socket) return;
      this.client = null;
      this.callbacks?.detached();
    };
    socket.on("error", (error) => {
      this.callbacks?.error(error);
      detach();
    });
    socket.on("close", detach);
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += decoder.write(chunk);
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let command: any;
        try {
          command = JSON.parse(line);
        } catch {
          continue;
        }
        if (!command || typeof command !== "object" || Array.isArray(command)) continue;
        const callbacks = this.callbacks;
        if (!callbacks) {
          this.send({
            type: "response",
            id: command.id,
            command: command.type,
            success: false,
            error: "Pi runtime reload is in progress. Retry after it completes.",
          });
          continue;
        }
        void callbacks.command(command).catch((error) => callbacks.error(error));
      }
    });
  }
}

type RetainedBridge = {
  transport: BridgeTransport;
  agentId: string | null;
  titleAttempted: boolean;
  timer: ReturnType<typeof setTimeout>;
};
const RELOAD_BRIDGE_KEY = "__piPaseoReloadTransportV1";

/** Same-process, same-session handoff only; never leave a disabled bridge forever. */
export function retainBridgeForReload(
  transport: BridgeTransport,
  agentId: string | null,
  titleAttempted: boolean,
  timeoutMs = 90_000,
): void {
  discardRetainedBridge();
  transport.suspend();
  const root = globalThis as Record<string, unknown>;
  const retained: RetainedBridge = {
    transport,
    agentId,
    titleAttempted,
    timer: setTimeout(() => {
      if (root[RELOAD_BRIDGE_KEY] === retained) discardRetainedBridge();
    }, timeoutMs),
  };
  retained.timer.unref?.();
  root[RELOAD_BRIDGE_KEY] = retained;
}

export async function takeBridgeAfterReload(
  sessionFile: string | undefined,
  drainMs = ENDPOINT_DRAIN_MS,
): Promise<Omit<RetainedBridge, "timer"> | undefined> {
  const root = globalThis as Record<string, unknown>;
  const retained = root[RELOAD_BRIDGE_KEY] as RetainedBridge | undefined;
  if (!retained) return undefined;
  if (retained.transport.sessionFile !== sessionFile) {
    discardRetainedBridge();
    return undefined;
  }
  delete root[RELOAD_BRIDGE_KEY];
  clearTimeout(retained.timer);
  // A retained transport has the old module's prototype. Upgrade methods in
  // place, keep only the live controller connection and let bind() start every
  // endpoint from this module. close() owns their cleanup.
  Object.setPrototypeOf(retained.transport, BridgeTransport.prototype);
  await retained.transport.adoptAfterReload(drainMs);
  return {
    transport: retained.transport,
    agentId: retained.agentId,
    titleAttempted: retained.titleAttempted,
  };
}

export function discardRetainedBridge(): void {
  const root = globalThis as Record<string, unknown>;
  const retained = root[RELOAD_BRIDGE_KEY] as RetainedBridge | undefined;
  if (!retained) return;
  delete root[RELOAD_BRIDGE_KEY];
  clearTimeout(retained.timer);
  retained.transport.close();
}

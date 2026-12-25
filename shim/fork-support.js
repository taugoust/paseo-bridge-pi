import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { paseoTargetOptions } from "./paseo-target.js";

const CHAT_HISTORY_OPEN = "<chat-history-summary>";
const CHAT_HISTORY_CLOSE = "</chat-history-summary>";

function normalizePath(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  return path.resolve(expanded);
}

function textContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

export function parseForkPrompt(message) {
  if (typeof message !== "string") return null;
  const start = message.indexOf(CHAT_HISTORY_OPEN);
  if (start === -1) return null;
  const endStart = message.lastIndexOf(CHAT_HISTORY_CLOSE);
  if (endStart === -1) return null;
  const end = endStart + CHAT_HISTORY_CLOSE.length;
  const history = message.slice(start + CHAT_HISTORY_OPEN.length, endStart).trim();
  const lines = history.split("\n");
  if (lines[0]?.trim() !== "Chat history from a previous Paseo agent.") return null;

  let agentTitle = null;
  let cwd = null;
  const identity = {};
  const identityFields = new Set();
  let identityError = null;
  let bodyStart = 1;
  for (; bodyStart < lines.length; bodyStart += 1) {
    const line = lines[bodyStart];
    if (!line.trim()) {
      bodyStart += 1;
      break;
    }
    if (line.startsWith("Source agent: "))
      agentTitle = line.slice("Source agent: ".length).trim() || null;
    else if (line.startsWith("Source directory: "))
      cwd = line.slice("Source directory: ".length).trim() || null;
    else {
      const fields = [
        ["Source agent ID", "agentId"],
        ["Source Pi session ID", "sessionId"],
        ["Source Pi entry ID", "entryId"],
      ];
      const field = fields.find(([label]) => line.startsWith(label));
      if (field) {
        const [label, key] = field;
        if (identityFields.has(key)) identityError = "fork identity contains duplicate fields";
        identityFields.add(key);
        identity[key] = line.startsWith(`${label}: `) ? line.slice(label.length + 2).trim() : "";
      }
    }
  }

  const body = lines.slice(bodyStart).join("\n").trim();
  const assistantMarker = "[Assistant] ";
  const assistantStart = body.lastIndexOf(`\n${assistantMarker}`);
  const boundaryText =
    assistantStart === -1
      ? body.startsWith(assistantMarker)
        ? body.slice(assistantMarker.length).trim()
        : null
      : body.slice(assistantStart + 1 + assistantMarker.length).trim();
  if (!boundaryText && identityFields.size === 0) return null;

  const before = message.slice(0, start).trim();
  const after = message.slice(end).trim();
  return {
    agentTitle,
    cwd,
    ...(identityFields.size ? { identity, identityError } : {}),
    body,
    boundaryText,
    nextPrompt: [before, after].filter(Boolean).join("\n\n"),
  };
}

function readAgentMap(agentMapFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(agentMapFile, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { map: {}, error: "fork source map file is invalid" };
    }
    return { map: parsed, error: null };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { map: {}, error: "fork source map file is missing" };
    }
    if (error instanceof SyntaxError) {
      return { map: {}, error: "fork source map file is invalid" };
    }
    return { map: {}, error: "fork source map file is unreadable" };
  }
}

export function listPaseoAgents(options = {}) {
  const cli = options.paseoCli || process.env.PASEO_CLI || "paseo";
  const target = paseoTargetOptions(process.env);
  const result = spawnSync(
    cli,
    [...(options.cliArgsPrefix ?? []), "agent", "ls", "-g", "--json", ...target.args],
    {
      encoding: "utf8",
      env: target.env,
      timeout: options.timeoutMs ?? 10_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not list Paseo agents: ${(result.stderr || result.stdout || "unknown error").trim()}`,
    );
  }
  const parsed = JSON.parse(result.stdout);
  if (!Array.isArray(parsed)) throw new Error("Paseo agent list did not return an array");
  return parsed;
}

function matchingSourceAgents(fork, targetAgentId, agents) {
  const expectedCwd = normalizePath(fork.cwd);
  return agents.filter((agent) => {
    if (!agent || agent.id === targetAgentId) return false;
    if (fork.agentTitle && agent.name !== fork.agentTitle) return false;
    if (expectedCwd && normalizePath(agent.cwd) !== expectedCwd) return false;
    return true;
  });
}

function resolveIdentitySource(fork, targetAgentId, agents, agentMap, agentMapError) {
  if (fork.identityError) throw new Error(fork.identityError);
  const identity = fork.identity;
  if (!identity) return null;
  if (["agentId", "sessionId", "entryId"].some((key) => !identity[key])) {
    throw new Error("fork identity is incomplete");
  }
  if (
    /[\s\x00-\x1f\x7f]/.test(identity.agentId) ||
    /[\s\x00-\x1f\x7f]/.test(identity.entryId) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(identity.sessionId)
  ) {
    throw new Error("fork identity is malformed");
  }
  if (identity.agentId === targetAgentId) throw new Error("fork source agent is the target agent");
  const sourceAgents = agents.filter((agent) => agent?.id === identity.agentId);
  if (!sourceAgents.length) throw new Error("fork source agent is stale or unattached");
  if (sourceAgents.length > 1) throw new Error("fork source agent identity is ambiguous");
  const sourceAgent = sourceAgents[0];
  if (agentMapError) throw new Error(agentMapError);
  const candidates = Object.entries(agentMap).filter(([, agentId]) => agentId === identity.agentId);
  if (!candidates.length) throw new Error("fork source session is not mapped");
  let missingFile = false;
  let corruptFile = false;
  let wrongSessionId = false;
  let sessionMatch = null;
  for (const [sessionFile] of candidates) {
    if (!fs.existsSync(sessionFile)) {
      missingFile = true;
      continue;
    }
    let session;
    try {
      session = readSession(sessionFile);
    } catch {
      corruptFile = true;
      continue;
    }
    if (session.header.id !== identity.sessionId) {
      wrongSessionId = true;
      continue;
    }
    if (sessionMatch) throw new Error("fork source session identity is ambiguous");
    sessionMatch = { sessionFile, session };
  }
  if (!sessionMatch) {
    if (wrongSessionId) throw new Error("fork source session ID does not match");
    if (corruptFile) throw new Error("fork source session file is corrupt");
    if (missingFile) throw new Error("fork source session file is missing");
    throw new Error("fork source session identity is stale");
  }
  const entry = sessionMatch.session.entries.find(
    (candidate) => candidate?.id === identity.entryId,
  );
  if (!entry) throw new Error("fork source entry identity is stale or missing");
  return {
    sourceAgent,
    sourceAgentId: identity.agentId,
    sourceSessionFile: sessionMatch.sessionFile,
    sourceEntryId: identity.entryId,
    sourceWorkspaceId: sourceAgent.workspaceId ?? null,
    sourceSnapshot: sessionMatch.session,
  };
}

function readSession(sessionFile) {
  const records = fs
    .readFileSync(sessionFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const header = records.find((entry) => entry?.type === "session");
  if (!header || typeof header.cwd !== "string")
    throw new Error(`invalid Pi session: ${sessionFile}`);
  return { header, entries: records.filter((entry) => entry?.type !== "session") };
}

function assistantEntries(entries, historyBody) {
  const matches = [];
  for (const entry of entries) {
    if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
    const text = textContent(entry.message.content).trim();
    if (!text) continue;
    const needle = `[Assistant] ${text}`;
    for (
      let start = historyBody.indexOf(needle);
      start !== -1;
      start = historyBody.indexOf(needle, start + 1)
    ) {
      if (start && historyBody[start - 1] !== "\n") continue;
      const end = start + needle.length;
      const tail = historyBody.slice(end);
      // Match complete native text first: markers inside it are not delimiters.
      const trailingTools =
        /^\n+\[(?!Assistant\]|User\])[^\]\n]+\](?: |\n|$)/.test(tail) &&
        !/^\[(?:Assistant|User)\]/m.test(tail);
      if (!tail || trailingTools) matches.push({ entry, start, end, trailingTools });
    }
  }
  return matches.filter(
    (match) => !matches.some((other) => other.start < match.start && other.end > match.start),
  );
}

// Query the running session, never infer its active leaf from JSONL append order.
// branch()/resetLeaf() can move the native cursor without writing a record.
export function readLiveForkSnapshot(sessionFile) {
  const key = crypto.createHash("sha256").update(path.resolve(sessionFile)).digest("hex");
  let record;
  try {
    record = JSON.parse(
      fs.readFileSync(
        path.join(os.homedir(), ".pi", "paseo-bridge", "runtimes", `${key}.json`),
        "utf8",
      ),
    );
  } catch {
    /* Fall back to the ordinary session socket. */
  }
  const dir = process.env.XDG_RUNTIME_DIR
    ? path.join(process.env.XDG_RUNTIME_DIR, "pi-paseo")
    : path.join(os.homedir(), ".pi", "paseo-bridge");
  const socketPath = `${record?.bridgeSocket || path.join(dir, `${key.slice(0, 20)}.sock`)}.fork`;
  // A Pi /reload restarts this endpoint. Retry a missing or refusing socket briefly.
  const script = `
    const net = require('node:net');
    const retryUntil = Date.now() + 1000;
    const attempt = () => {
      const socket = net.connect(process.argv[1]);
      let buffer = '';
      socket.setTimeout(5000, () => process.exit(2));
      socket.on('error', error => {
        if ((error.code === 'ENOENT' || error.code === 'ECONNREFUSED') && Date.now() < retryUntil) {
          socket.destroy();
          setTimeout(attempt, 50);
          return;
        }
        process.exit(2);
      });
      socket.on('data', chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\\n')) !== -1) {
          const line = buffer.slice(0,end); buffer = buffer.slice(end+1);
          let value; try { value = JSON.parse(line); } catch { continue; }
          if (value.id === 'fork-snapshot' && value.type === 'response') {
            process.stdout.write(JSON.stringify(value)); socket.end();
          }
        }
      });
    };
    attempt();`;
  const result = spawnSync(process.execPath, ["-e", script, socketPath], {
    encoding: "utf8",
    timeout: 6000,
    maxBuffer: 64 * 1024 * 1024,
  });
  let response;
  try {
    response = JSON.parse(result.stdout);
  } catch {
    /* Fail closed below. */
  }
  if (
    result.status !== 0 ||
    !response?.success ||
    response.data?.sessionFile !== path.resolve(sessionFile)
  ) {
    throw new Error(
      "could not obtain the current native branch snapshot. Update the source bridge and retry",
    );
  }
  return response.data;
}

function branchEntries(entries, leafId) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch = [],
    seen = new Set();
  for (let id = leafId; id;) {
    if (seen.has(id) || !byId.has(id)) throw new Error("invalid native branch snapshot");
    seen.add(id);
    const entry = byId.get(id);
    branch.push(entry);
    id = entry.parentId;
  }
  return branch.reverse();
}

function effectiveForkBranch(branch) {
  const compactionIndex = branch.findLastIndex((entry) => entry.type === "compaction");
  if (compactionIndex === -1) return branch;
  const compaction = branch[compactionIndex];
  const firstKeptId = compaction.firstKeptEntryId;
  if (firstKeptId === compaction.id) {
    return [compaction, ...branch.slice(compactionIndex + 1)];
  }
  const firstKeptIndex = branch.findIndex(
    (entry, index) => index < compactionIndex && entry.id === firstKeptId,
  );
  if (firstKeptIndex === -1) throw new Error("invalid native compaction checkpoint");
  return [
    compaction,
    ...branch.slice(firstKeptIndex, compactionIndex),
    ...branch.slice(compactionIndex + 1),
  ];
}

function validateToolContext(messages) {
  const pending = new Set();
  let batch = null;
  for (const message of messages) {
    if (message.role === "toolResult") {
      if (!pending.delete(message.toolCallId))
        throw new Error("unmatched tool result in native fork context");
    } else {
      if (pending.size)
        throw new Error("incomplete tool exchange in native fork context. Retry when complete");
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block.type === "toolCall") {
          if (!block.id || pending.has(block.id)) throw new Error("invalid native tool call IDs");
          pending.add(block.id);
          batch = message;
        }
      }
    }
  }
  return pending.size ? batch : null;
}

export function resolveForkSource(input) {
  const agentMapFile =
    input.agentMapFile ?? path.join(os.homedir(), ".pi", "paseo-bridge", "agents.json");
  const agentMapState = readAgentMap(agentMapFile);
  const identityMatch = resolveIdentitySource(
    input.fork,
    input.targetAgentId,
    input.agents,
    agentMapState.map,
    agentMapState.error,
  );
  if (identityMatch) {
    const manifest = (input.readSnapshot ?? readLiveForkSnapshot)(identityMatch.sourceSessionFile);
    if (manifest.sessionFile !== path.resolve(identityMatch.sourceSessionFile)) {
      throw new Error("fork source snapshot belongs to a different session");
    }
    const snapshot = { ...identityMatch.sourceSnapshot, ...manifest };
    if (snapshot.header?.id !== input.fork.identity.sessionId) {
      throw new Error("fork source snapshot has a different session ID");
    }
    if (!Array.isArray(snapshot.entries)) {
      throw new Error("fork source snapshot has no native entries");
    }
    const branch = branchEntries(snapshot.entries, snapshot.leafId);
    const boundary = branch.findIndex((entry) => entry.id === identityMatch.sourceEntryId);
    if (boundary === -1) throw new Error("fork source entry is not on the current native branch");
    const selectedBranch = branch.slice(0, boundary + 1);
    const effectiveBranch = effectiveForkBranch(selectedBranch);
    let context;
    if (identityMatch.sourceEntryId === snapshot.leafId) {
      if (!Array.isArray(snapshot.messages)) {
        throw new Error("missing native session context in fork snapshot");
      }
      context = snapshot.messages;
    } else {
      context = effectiveBranch
        .filter((entry) => entry.type === "message")
        .map((entry) => entry.message);
    }
    const unfinished = validateToolContext(context);
    if (unfinished) {
      const callIds = unfinished.content
        .filter((block) => block.type === "toolCall")
        .map((block) => block.id);
      const index = effectiveBranch.findIndex(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          entry.message.content?.some(
            (block) => block.type === "toolCall" && callIds.includes(block.id),
          ),
      );
      if (
        index < 1 ||
        !effectiveBranch
          .slice(0, index)
          .some((entry) => entry.type === "message" && entry.message.role === "assistant")
      ) {
        throw new Error("cannot safely trim unfinished tools to a completed native checkpoint");
      }
      identityMatch.sourceEntryId = effectiveBranch[index - 1].id;
      identityMatch.trimmedIncompleteTools = true;
    }
    identityMatch.sourceSnapshot = { header: snapshot.header, entries: snapshot.entries };
    return identityMatch;
  }
  const agentMap = agentMapState.map;
  const agentsById = new Map(input.agents.map((agent) => [agent.id, agent]));
  const sourceAgents = matchingSourceAgents(input.fork, input.targetAgentId, input.agents);
  const sourceIds = new Set(sourceAgents.map((agent) => agent.id));
  const matches = [];

  for (const [sessionFile, agentId] of Object.entries(agentMap)) {
    if (!sourceIds.has(agentId) || !fs.existsSync(sessionFile)) continue;
    let session;
    try {
      session = readSession(sessionFile);
    } catch {
      continue;
    }
    if (input.fork.cwd && normalizePath(session.header.cwd) !== normalizePath(input.fork.cwd))
      continue;
    for (const { entry, trailingTools } of assistantEntries(session.entries, input.fork.body)) {
      matches.push({
        sourceAgent: agentsById.get(agentId),
        sourceAgentId: agentId,
        sourceSessionFile: sessionFile,
        sourceEntryId: entry.id,
        trailingTools,
        sourceWorkspaceId: agentsById.get(agentId)?.workspaceId ?? null,
      });
    }
  }

  if (matches.length === 0) {
    throw new Error("could not match the Paseo fork context to an attached Pi session entry");
  }
  if (matches.length > 1) {
    throw new Error(
      "the Paseo fork context matched multiple Pi session entries. Refusing an ambiguous fork",
    );
  }
  const match = matches[0];
  if (match.trailingTools) {
    const manifest = (input.readSnapshot ?? readLiveForkSnapshot)(match.sourceSessionFile);
    const snapshot = { ...readSession(match.sourceSessionFile), ...manifest };
    const anchors = assistantEntries(snapshot.entries, input.fork.body);
    if (anchors.length !== 1 || anchors[0].entry.id !== match.sourceEntryId) {
      throw new Error("the current native snapshot has ambiguous or missing assistant anchors");
    }
    const branch = branchEntries(snapshot.entries, snapshot.leafId);
    if (!branch.some((entry) => entry.id === match.sourceEntryId)) {
      throw new Error("the terminal assistant anchor is not on the current native branch");
    }
    if (!Array.isArray(snapshot.messages))
      throw new Error("missing native session context in fork snapshot");
    const unfinished = validateToolContext(snapshot.messages);
    match.sourceEntryId = snapshot.leafId;
    if (unfinished) {
      const callIds = unfinished.content
        .filter((block) => block.type === "toolCall")
        .map((block) => block.id);
      const index = branch.findIndex(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          entry.message.content?.some(
            (block) => block.type === "toolCall" && callIds.includes(block.id),
          ),
      );
      if (
        index < 1 ||
        !branch
          .slice(0, index)
          .some((entry) => entry.type === "message" && entry.message.role === "assistant")
      ) {
        throw new Error("cannot safely trim unfinished tools to a completed native checkpoint");
      }
      match.sourceEntryId = branch[index - 1].id;
      match.trimmedIncompleteTools = true;
    }
    match.sourceSnapshot = { header: snapshot.header, entries: snapshot.entries };
  }
  return match;
}

export function createForkedSession(sourceSessionFile, sourceEntryId, snapshot) {
  const { header, entries } = snapshot ?? readSession(sourceSessionFile);
  const byId = new Map(
    entries.filter((entry) => typeof entry?.id === "string").map((entry) => [entry.id, entry]),
  );
  const reversed = [];
  let currentId = sourceEntryId;
  const seen = new Set();
  while (currentId) {
    if (seen.has(currentId)) throw new Error("cycle in Pi session entry parents");
    seen.add(currentId);
    const entry = byId.get(currentId);
    if (!entry) throw new Error(`entry ${currentId} was not found in ${sourceSessionFile}`);
    reversed.push(entry);
    currentId = entry.parentId ?? null;
  }
  const branch = reversed.reverse().filter((entry) => entry.type !== "label");
  let parentId = null;
  const rechained = branch.map((entry) => {
    const result = { ...entry, parentId };
    parentId = entry.id;
    return result;
  });
  if (!rechained.some((entry) => entry.type === "message" && entry.message?.role === "assistant")) {
    throw new Error("cannot persist a fork without an assistant message");
  }

  const timestamp = new Date().toISOString();
  const sessionId = crypto.randomUUID();
  const output = path.join(
    path.dirname(sourceSessionFile),
    `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`,
  );
  const forkHeader = {
    type: "session",
    version: header.version,
    id: sessionId,
    timestamp,
    cwd: header.cwd,
    parentSession: sourceSessionFile,
  };
  const content =
    [forkHeader, ...rechained].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  fs.writeFileSync(output, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  return output;
}

export function resolveForkPlan(input) {
  const fork = parseForkPrompt(input.command?.message);
  if (!fork) return null;
  const agents = input.agents ?? listPaseoAgents(input);
  const targetAgent = agents.find((agent) => agent.id === input.targetAgentId);
  if (!targetAgent) throw new Error(`new Paseo agent ${input.targetAgentId} was not found`);
  const source = resolveForkSource({
    fork,
    targetAgentId: input.targetAgentId,
    agents,
    agentMapFile: input.agentMapFile,
    readSnapshot: input.readSnapshot,
  });
  return {
    ...source,
    targetAgentId: input.targetAgentId,
    targetWorkspaceId: targetAgent.workspaceId ?? null,
    placement:
      source.sourceWorkspaceId && source.sourceWorkspaceId === targetAgent.workspaceId
        ? "pane"
        : "window",
    nextPrompt: fork.nextPrompt,
    fork,
  };
}

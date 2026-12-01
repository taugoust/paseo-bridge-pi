import type { PiMemoryEntry, PiMemoryRequest } from "../shared/memory";

const DAY_MS = 24 * 60 * 60 * 1000;

export function memoryActionRequest(
  action: "accept" | "reject" | "forget",
  entry: PiMemoryEntry,
): PiMemoryRequest {
  return { kind: action, id: entry.id, expected: entry.body };
}

export function memoryEditRequest(entry: PiMemoryEntry, value: string): PiMemoryRequest {
  return { kind: "edit", id: entry.id, expected: entry.body, value: value.trim() };
}

export function memorySearchRequest(query: string): PiMemoryRequest {
  return { kind: "search", query: query.trim() };
}

/** Short relative time for an ISO timestamp, like "5m ago". */
export function formatWhen(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(time).toLocaleDateString();
}

/** Whole days between a YYYY-MM-DD date and today, in local time. */
export function daysSince(date: string, now: number = Date.now()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const then = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  ).getTime();
  const today = new Date(now);
  const todayStart = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  ).getTime();
  return Math.max(0, Math.round((todayStart - then) / DAY_MS));
}

export function formatAge(date: string, now: number = Date.now()): string {
  const days = daysSince(date, now);
  if (days === null) return "";
  if (days === 0) return "updated today";
  if (days === 1) return "updated yesterday";
  return `updated ${days} days ago`;
}

/** Collapse whitespace for one-line fields. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function memoryLabel(kind: "fact" | "lesson"): string {
  return kind === "fact" ? "Fact" : "Lesson";
}

/** The memory itself is what the user reads. Facts keep their key only as detail. */
export function memoryText(entry: PiMemoryEntry): string {
  return entry.body;
}

/** One short line of context: kind, then category and source when they say something. */
export function memoryMeta(entry: PiMemoryEntry): string {
  const parts = [memoryLabel(entry.kind)];
  if (entry.category) parts.push(entry.category);
  if (entry.source && entry.source !== "consolidation") parts.push(entry.source);
  return parts.join(" · ");
}

/** A fact's key is useful when it is opened. Lessons have no separate name. */
export function memoryDetail(entry: PiMemoryEntry): string | undefined {
  return entry.kind === "fact" ? entry.title : undefined;
}

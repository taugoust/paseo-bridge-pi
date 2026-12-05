import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspaceId = z.string().min(1).max(256);
const memoryId = z.string();
const memoryEntry = z
  .object({
    kind: z.enum(["fact", "lesson"]),
    id: memoryId,
    title: z.string(),
    body: z.string(),
    createdAt: z.string().optional(),
    source: z.string().optional(),
    category: z.string().optional(),
    project: z.string().optional(),
  })
  .strict();
const memoryRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list") }).strict(),
  z.object({ kind: z.literal("search"), query: z.string().max(2000) }).strict(),
  z
    .object({
      kind: z.literal("accept"),
      id: memoryId,
      expected: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("reject"),
      id: memoryId,
      expected: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("forget"),
      id: memoryId,
      expected: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("edit"),
      id: memoryId,
      expected: z.string(),
      value: z.string().trim().min(1).max(8000),
    })
    .strict(),
]);
const response = z
  .object({
    protocol: z.literal(1),
    state: z.enum(["ready", "unavailable"]),
    pending: z.array(memoryEntry).max(1000),
    facts: z.array(memoryEntry).max(1000),
    lessons: z.array(memoryEntry).max(1000),
    results: z.array(memoryEntry).max(1000).optional(),
    message: z.string().max(4000).optional(),
  })
  .strict();

export const piMemoryRpc = defineRpc({
  name: "pi_memory",
  input: z.object({ workspaceId, request: memoryRequest }).strict(),
  output: response,
});

export type PiMemoryEntry = z.infer<typeof memoryEntry>;
export type PiMemoryRequest = z.infer<typeof memoryRequest>;
export type PiMemoryResponse = z.infer<typeof response>;

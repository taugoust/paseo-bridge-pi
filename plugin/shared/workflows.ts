import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { goalManagementSchema } from "./goal-management";
import { questionnaireInputSchema, questionnaireAnswerSchema } from "./questionnaire";
const id = z.string().min(1).max(256);
const continuationLimitsSchema = z
  .object({
    automaticTurns: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
    noProgressTurns: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  })
  .strict();
export const goalQuestionSchema = z
  .object({
    id: z.string().min(1).max(128),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    at: z.number().int().nonnegative().max(8640000000000000),
    workerEpoch: z.string().min(1).max(128),
    status: z.enum(["pending", "answered", "cancelled"]),
    attachmentIds: z
      .array(z.string().uuid())
      .max(8)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
    request: questionnaireInputSchema,
    answer: questionnaireAnswerSchema.optional(),
    answeredAt: z.number().int().nonnegative().max(8640000000000000).optional(),
  })
  .strict();
// Retrospective events have no answer-routing authority.
export const goalQuestionHistoryEventSchema = z
  .object({
    id: z.string(),
    questionId: z.string().optional(),
    path: z.enum(["questionnaire", "guidance", "legacy"]),
    kind: z.enum(["asked", "routed", "answered"]),
    at: z.number().int().nonnegative().max(8640000000000000),
    actor: z
      .object({
        kind: z.enum(["agent", "user", "unattributed"]),
        sessionId: z.string().optional(),
        childId: z.string().optional(),
        workerEpoch: z.string().optional(),
      })
      .strict(),
    route: z.enum(["parent", "escalated", "user", "unattributed"]),
    text: z.string(),
    relatedQuestionId: z.string().optional(),
  })
  .strict();
// Optional for legacy runtimes; only durable producer records belong here.
export const goalStorySchema = z
  .object({
    version: z.literal(1),
    coverage: z
      .object({
        timelineTruncated: z.boolean().optional(),
        activityTruncated: z.boolean().optional(),
        questionsTruncated: z.boolean().optional(),
        questionHistoryTruncated: z.boolean().optional(),
      })
      .strict()
      .optional(),
    timeline: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            at: z.number().int().nonnegative().max(8640000000000000),
            kind: z.enum([
              "created",
              "started",
              "paused",
              "resumed",
              "blocked",
              "completed",
              "cleared",
              "edited",
              "task",
            ]),
            text: z.string().min(1).max(4000),
            taskId: z.string().min(1).max(128).optional(),
            taskStatus: z.enum(["pending", "in_progress", "completed", "blocked"]).optional(),
          })
          .strict(),
      )
      .max(200),
    activity: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            at: z.number().int().nonnegative().max(8640000000000000),
            text: z.string().min(1).max(4000),
          })
          .strict(),
      )
      .max(200),
    questions: z.array(goalQuestionSchema).max(100).optional(),
    questionHistory: z.array(goalQuestionHistoryEventSchema).optional(),
  })
  .strict();
export const goalReviewReferenceSchema = z
  .object({
    id: z.string().uuid(),
    goalId: z.string().uuid(),
    taskId: z.string().min(1).max(128),
    childId: z.string().min(1).max(128),
    attempt: z.number().int().positive(),
    title: z.string().min(1).max(160),
    role: z.enum(["source", "deliverable"]),
    kind: z.enum(["text", "image", "link"]),
    at: z.number().int().nonnegative(),
    target: z.string().min(1).max(4096),
    workerEpoch: z.string().min(1).max(128).optional(),
    questionId: z.string().min(1).max(128).optional(),
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    bytes: z
      .number()
      .int()
      .nonnegative()
      .max(256 * 1024)
      .optional(),
    mime: z.enum(["text/plain", "image/png"]).optional(),
  })
  .strict()
  .superRefine((ref, context) => {
    if (ref.questionId !== undefined && ref.workerEpoch === undefined)
      context.addIssue({ code: "custom", message: "Question references require a worker epoch" });
    if (ref.kind === "link") {
      let safe = false;
      try {
        const url = new URL(ref.target);
        safe = url.protocol === "https:" && !url.username && !url.password;
      } catch {}
      if (!safe || ref.sha256 !== undefined || ref.bytes !== undefined || ref.mime !== undefined)
        context.addIssue({ code: "custom", message: "Invalid review link" });
    } else if (
      !ref.sha256 ||
      ref.bytes === undefined ||
      (ref.kind === "text"
        ? ref.mime !== "text/plain" || ref.bytes > 32 * 1024
        : ref.mime !== "image/png")
    )
      context.addIssue({ code: "custom", message: "Invalid review file" });
  });
export const goalReviewPreviewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().max(32 * 1024) }).strict(),
  z
    .object({
      kind: z.literal("image"),
      dataUri: z
        .string()
        .max(360 * 1024)
        .regex(/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/),
    })
    .strict(),
  z
    .object({
      kind: z.literal("link"),
      url: z
        .string()
        .max(4096)
        .url()
        .refine((value) => {
          const url = new URL(value);
          return url.protocol === "https:" && !url.username && !url.password;
        }),
    })
    .strict(),
]);
export const goalPlanningSchema = z
  .object({
    dependencies: z
      .array(
        z
          .object({
            taskId: z.string().min(1).max(128),
            waitsFor: z.array(z.string().min(1).max(128)).max(49),
          })
          .strict(),
      )
      .max(50),
    blockers: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            at: z.number().int().nonnegative(),
            reason: z.string().trim().min(1).max(500),
            evidence: z.string().trim().min(1).max(2000),
            taskId: z.string().min(1).max(128).optional(),
            clearedAt: z.number().int().nonnegative().optional(),
          })
          .strict()
          .refine((value) => value.clearedAt === undefined || value.clearedAt >= value.at),
      )
      .max(32),
  })
  .strict();
export const goalPrSchema = z
  .object({
    ref: z.string().min(1).max(512),
    url: z.string().max(4096).url(),
    title: z.string().max(1000).optional(),
    branch: z.string().max(512).optional(),
    head: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/)
      .optional(),
    state: z.enum(["open", "merged", "closed"]),
    ci: z.enum(["green", "pending", "failed"]).nullable(),
    checkedAt: z.number().nonnegative(),
  })
  .strict();
export const goalCheckSchema = z
  .object({
    command: z.string().min(1).max(1024),
    verdict: z.enum(["ok", "pending", "failed", "closed"]),
    detail: z.string().max(200).optional(),
    at: z.number().nonnegative(),
  })
  .strict();
const goalStatusSchema = z.enum([
  "paused",
  "active",
  "blocked",
  "usage_limited",
  "budget_limited",
  "complete",
  "cleared",
]);
const subGoalFieldsSchema = z
  .object({
    id,
    objective: z.string().max(4000),
    status: goalStatusSchema,
    taskCount: z.number().int().nonnegative(),
    completedTasks: z.number().int().nonnegative(),
    waiting: z.string().max(1000).nullable(),
  })
  .strict();
type SubGoalOverview = z.infer<typeof subGoalFieldsSchema> & { subGoals?: SubGoalOverview[] };
const subGoalOverviewSchema: z.ZodType<SubGoalOverview> = subGoalFieldsSchema.extend({
  subGoals: z.lazy(() => z.array(subGoalOverviewSchema)).optional(),
});
export const delegatedGoalEntrySchema = z
  .object({
    parent: id.optional(),
    subGoals: z.array(subGoalOverviewSchema).optional(),
    brief: z.string().max(4000).optional(),
    management: goalManagementSchema.optional(),
    startState: z
      .object({
        state: z.enum(["idle", "queued", "claimed"]),
        runId: z.string().max(256).nullable(),
      })
      .strict()
      .optional(),
    planning: goalPlanningSchema.optional(),
    prs: z.array(goalPrSchema).max(50).optional(),
    checks: z.array(goalCheckSchema).max(50).optional(),
    review: z.array(goalReviewReferenceSchema).max(16).optional(),
    reviewTruncated: z.boolean().optional(),
    diagnostics: z
      .object({
        waitDeadline: z.number().nonnegative().nullable().optional(),
        lastTaskUpdateAt: z.number().nonnegative().nullable().optional(),
        lastWake: z
          .object({
            at: z.number().nonnegative(),
            reason: z.enum(["deadline", "custom_message", "user_input", "explicit_resume"]),
            customType: z.string().max(128).optional(),
          })
          .strict()
          .nullable()
          .optional(),
        lastBlocker: z
          .object({
            at: z.number().nonnegative(),
            reason: z.string().max(1000),
            evidence: z.string().max(4000),
            repeatedTurns: z.number().int().nonnegative(),
          })
          .strict()
          .nullable()
          .optional(),
      })
      .strict()
      .optional(),
    story: goalStorySchema.optional(),
    piAuto: z
      .object({
        draftId: id.nullable(),
        checkedAt: z.number().int().nonnegative().max(8640000000000000).nullable(),
        // Same bounds as the producer's display view (pae subagent/pi-auto-goal-backend.ts).
        vm: z
          .array(
            z
              .object({
                kind: z.enum(["vm_launch", "vm_identity", "vm_boot"]),
                key: z
                  .string()
                  .min(1)
                  .max(1024)
                  .regex(/^[^\0\r\n]+$/),
                status: z.enum(["present", "gone", "unknown"]),
              })
              .strict(),
          )
          .max(1000),
        summary: z.string().max(1000),
      })
      .strict()
      .optional(),
    denialBudget: z
      .object({
        total: z.number().int().nonnegative(),
        consecutive: z.number().int().nonnegative(),
        stopped: z.boolean(),
      })
      .strict()
      .optional(),
    observation: z
      .object({
        state: z.enum(["current", "unavailable"]),
        at: z.number().int().nonnegative().optional(),
        reason: z.string().max(1000).optional(),
      })
      .strict()
      .optional(),
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    text: z.string().min(1).max(4000),
    status: goalStatusSchema,
    tasks: z
      .array(
        z
          .object({
            id: z.string().max(128),
            text: z.string().max(503),
            status: z.enum(["pending", "in_progress", "completed", "blocked"]),
          })
          .strict(),
      )
      .max(50),
    child: z
      .object({
        taskId: z.string().max(128),
        childId: z.string().max(128),
        jobId: z.string().max(128),
        attempt: z.number().int().positive(),
        model: z.string().min(1).max(512).optional(),
      })
      .strict()
      .nullable(),
    tokenBudget: z.number().int().positive().max(1_000_000).nullable(),
    tokensUsed: z.number().nonnegative(),
    continuationLimits: continuationLimitsSchema.optional(),
    automaticTurns: z.number().int().nonnegative(),
    noProgressTurns: z.number().int().nonnegative(),
    summary: z.string().max(6000).nullable(),
    waiting: z.string().max(1000).nullable(),
  })
  .strict()
  .superRefine((entry, context) => {
    if (entry.review?.some((ref) => ref.goalId !== entry.id))
      context.addIssue({ code: "custom", message: "Review reference belongs to another goal" });
    for (const question of entry.story?.questions ?? [])
      for (const id of question.attachmentIds ?? []) {
        const ref = entry.review?.find((ref) => ref.id === id);
        if (
          !ref
            ? entry.reviewTruncated !== true
            : ref.questionId !== question.id || ref.workerEpoch !== question.workerEpoch
        )
          context.addIssue({ code: "custom", message: "Question attachment ownership changed" });
      }
    if (entry.planning) {
      const ids = new Set(entry.tasks.map((task) => task.id)),
        edges = new Map<string, string[]>();
      for (const edge of entry.planning.dependencies) {
        if (
          !ids.has(edge.taskId) ||
          edges.has(edge.taskId) ||
          new Set(edge.waitsFor).size !== edge.waitsFor.length ||
          edge.waitsFor.some((id) => !ids.has(id) || id === edge.taskId)
        )
          context.addIssue({
            code: "custom",
            message: "Dependencies must reference distinct tasks in this goal",
          });
        edges.set(edge.taskId, edge.waitsFor);
      }
      const visiting = new Set<string>(),
        visited = new Set<string>();
      function visit(id: string): boolean {
        if (visiting.has(id)) return false;
        if (visited.has(id)) return true;
        visiting.add(id);
        for (const other of edges.get(id) ?? []) if (!visit(other)) return false;
        visiting.delete(id);
        visited.add(id);
        return true;
      }
      if ([...edges.keys()].some((id) => !visit(id)))
        context.addIssue({ code: "custom", message: "Task dependency cycle" });
      if (
        new Set(entry.planning.blockers.map((blocker) => blocker.id)).size !==
        entry.planning.blockers.length
      )
        context.addIssue({ code: "custom", message: "Duplicate blocker identity" });
    }
  });
export const worktreeRemovalPreviewSchema = z
  .object({
    path: z.string().max(4096),
    changedFiles: z.number().int().min(0),
    untrackedFiles: z.number().int().min(0),
    unpushedCommits: z
      .array(z.object({ sha: z.string().min(1).max(64), subject: z.string().max(500) }).strict())
      .max(1000),
    activeWorkers: z.array(z.string().max(500)).max(100),
    lossFingerprint: z.string().min(1).max(256),
  })
  .strict();
export const maxDelegatedGoalEntries = 1000;
export const workflowSnapshotSchema = z
  .object({
    protocol: z.literal(1),
    goalBackend: z.enum(["native", "taskwarrior"]).optional(),
    capabilities: z
      .object({
        createPausedGoal: z.boolean().optional(),
        delegatedGoals: z.boolean().optional(),
        goalManagementV1: z.boolean().optional(),
        delegatedGoalExecution: z.boolean().optional(),
        goalLimitEditing: z.boolean().optional(),
        goalReview: z.boolean().optional(),
        goalPlanning: z.boolean().optional(),
      })
      .strict()
      .optional(),
    delegatedGoals: z
      .object({
        version: z.literal(1),
        revision: z.number().int().nonnegative(),
        entries: z.array(delegatedGoalEntrySchema).max(maxDelegatedGoalEntries),
        /** Saved Goals the bridge could not show (malformed or past the limit). */
        skipped: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    sessionId: id,
    serviceEpoch: z.string().uuid(),
    cwd: z.string().max(4096),
    model: z.string().max(512).nullable(),
    busy: z.boolean(),
    idle: z.boolean(),
    notice: z.string().max(6000).nullable(),
    operationId: z.string().uuid().nullable(),
    operationAction: z.string().max(64).nullable(),
    protectedPaths: z.array(z.string().max(4096)).max(100),
    dialog: z
      .object({
        id: z.string().uuid(),
        operationId: z.string().uuid(),
        kind: z.enum(["input", "select", "confirm"]),
        title: z.string().max(48000),
        message: z.string().max(48000),
        options: z.array(z.string().max(48000)).max(200),
      })
      .strict()
      .nullable(),
    worktreeRemovalPreview: z.unknown().nullable().optional(),
    worktrees: z
      .array(
        z
          .object({
            path: z.string().max(4096),
            createdInSession: z.boolean().optional(),
            // Presentation provenance, not lifecycle/removal authority. Optional on older runtimes.
            goalScopeSessionId: id.optional(),
            worktreeGoal: z
              .object({ sessionId: id, id, text: z.string().min(1).max(4000) })
              .strict()
              .optional(),
            repositoryPath: z.string().max(4096).optional(),
            repositoryLabel: z.string().max(4096).optional(),
            branch: z.string().max(4096).nullable(),
            head: z.string().max(64).nullable(),
            main: z.boolean(),
            current: z.boolean(),
            locked: z.boolean(),
            stale: z.boolean(),
            detached: z.boolean(),
            changedFiles: z.number().int().min(0).nullable().optional(),
            // Native server comparison statistics, not a changed-file count.
            diffStat: z
              .object({ additions: z.number().int().min(0), deletions: z.number().int().min(0) })
              .strict()
              .nullable()
              .optional(),
            // A physically verified recorded owner, not exhaustive agent membership.
            recordedOwner: z
              .object({
                ownerSessionId: z.string().min(1).max(256),
                taskId: z.string().regex(/^subagent-task-[a-f0-9]{24}$/),
                childId: z.string().regex(/^subagent-child-[a-f0-9]{24}$/),
                canonicalDisplayName: z.string().max(80).optional(),
              })
              .strict()
              .optional(),
            ownerTaskId: z.string().max(128).optional(),
            ownerTitle: z.string().max(500).optional(),
            workerStatus: z.string().max(40).optional(),
            inUse: z.boolean().optional(),
            includedChanges: z.boolean().optional(),
            setupError: z.string().max(2000).optional(),
          })
          .strict(),
      )
      .max(100),
    worktreeError: z.string().max(2000).nullable(),
    worktreeLoading: z.boolean(),
    worktreeRepositoryCount: z.number().int().min(0).optional(),
    worktreeContainer: z.boolean().optional(),
    goal: z
      .object({
        id,
        parent: id.optional(),
        subGoals: z.array(subGoalOverviewSchema).optional(),
        activationId: id.optional(),
        revision: z.number().int().nonnegative().optional(),
        continuationLimits: continuationLimitsSchema.optional(),
        effectiveLimits: continuationLimitsSchema.optional(),
        text: z.string().max(4000),
        tasks: z
          .array(
            z
              .object({
                id: z.string().max(128).optional(),
                text: z.string().max(4000),
                status: z.enum(["pending", "in_progress", "completed", "blocked"]),
              })
              .strict(),
          )
          .max(50)
          .optional(),
        status: z.enum([
          "active",
          "paused",
          "blocked",
          "usage_limited",
          "budget_limited",
          "complete",
        ]),
        waiting: z.string().max(1000).nullable(),
        prs: z.array(goalPrSchema).max(50).optional(),
        checks: z.array(goalCheckSchema).max(50).optional(),
        waitDeadline: z.number().nonnegative().nullable().optional(),
        lastTaskUpdateAt: z.number().nonnegative().nullable().optional(),
        lastWake: z
          .object({
            at: z.number().nonnegative(),
            reason: z.enum(["deadline", "custom_message", "user_input", "explicit_resume"]),
            customType: z.string().max(128).optional(),
          })
          .strict()
          .nullable()
          .optional(),
        lastBlocker: z
          .object({
            at: z.number().nonnegative(),
            reason: z.string().max(1000),
            evidence: z.string().max(4000),
            repeatedTurns: z.number().int().nonnegative(),
          })
          .strict()
          .nullable()
          .optional(),
        iteration: z.number().nonnegative(),
        tokensUsed: z.number().nonnegative(),
        tokenBudget: z.number().positive().nullable(),
        automaticTurns: z.number().nonnegative(),
        noProgressTurns: z.number().nonnegative(),
        safetyPauseCause: z.string().max(100).nullable(),
        summary: z.string().max(6000).nullable(),
      })
      .strict()
      .nullable(),
    lastCompletion: z
      .object({
        id,
        text: z.string().max(4000),
        summary: z.string().max(4000).nullable(),
      })
      .strict()
      .nullable(),
    completedGoals: z
      .array(
        z
          .object({
            id,
            text: z.string().max(4000),
            status: z.enum(["completed", "cleared"]),
            endedAt: z.number().nonnegative(),
            summary: z.string().max(4000).nullable(),
            tasks: z
              .array(
                z
                  .object({
                    id: z.string().max(128).optional(),
                    text: z.string().max(503),
                    status: z.enum(["pending", "in_progress", "completed", "blocked"]),
                  })
                  .strict(),
              )
              .max(50),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    limits: z
      .object({
        automaticTurns: z.number().positive().nullable(),
        noProgressTurns: z.number().positive().nullable(),
      })
      .strict(),
  })
  .strict();
const base = {
  sessionId: id,
  serviceEpoch: z.string().uuid(),
  requestId: z.string().uuid(),
};
export const workflowRequestSchema = z
  .discriminatedUnion("operation", [
    z
      .object({
        ...base,
        operation: z.literal("start"),
        action: z.enum([
          "goals.create",
          "goals.start",
          "goals.pause",
          "goals.resume",
          "goals.edit",
          "goals.limits",
          "goals.clear",
          "goals.complete",
          "goals.add_task",
          "goals.answer",
          "goals.reference",
          "goals.dependencies",
          "goals.blocker.add",
          "goals.blocker.clear",
          "worktree.add",
          "worktree.remove",
          "worktree.prune",
          "worktree.open",
          "goal.start",
          "goal.create_paused",
          "goal.edit",
          "goal.limits",
          "goal.pause",
          "goal.resume",
          "goal.clear",
          "goal.complete",
          "goal.add_task",
        ]),
        expectedGoalId: id.nullable(),
        expectedEntryRevision: z.number().int().positive().optional(),
        expectedActivationId: id.optional(),
        expectedGoalRevision: z.number().int().nonnegative().optional(),
        questionId: z.string().min(1).max(128).optional(),
        questionRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
        workerEpoch: z.string().min(1).max(128).optional(),
        answer: questionnaireAnswerSchema.optional(),
        reviewTitle: z.string().min(1).max(160).optional(),
        reviewTarget: z.string().min(1).max(4096).optional(),
        reviewRole: z.enum(["source", "deliverable"]).optional(),
        taskId: z.string().min(1).max(128).optional(),
        waitsFor: z.array(z.string().min(1).max(128)).max(49).optional(),
        blockerId: z.string().uuid().optional(),
        blockerTaskId: z.string().min(1).max(128).optional(),
        blockerReason: z.string().trim().min(1).max(500).optional(),
        blockerEvidence: z.string().trim().min(1).max(2000).optional(),
        expectedRegistryRevision: z.number().int().nonnegative().optional(),
        text: z.string().max(503).optional(),
        objective: z.string().max(4000).optional(),
        brief: z.string().max(4000).optional(),
        management: goalManagementSchema.optional(),
        // Mark complete: the user's summary. The extension adds the override itself.
        summary: z.string().min(1).max(2000).optional(),
        tokenBudget: z.number().int().positive().max(1_000_000).nullable().optional(),
        continuationLimits: continuationLimitsSchema.optional(),
        path: z.string().max(4096).optional(),
      })
      .strict(),
    z
      .object({
        ...base,
        operation: z.literal("send"),
        operationId: z.string().uuid(),
        dialogId: z.string().uuid(),
        value: z.union([z.string().max(8000), z.boolean(), z.null()]),
        confirmedLoss: z.string().min(1).max(256).optional(),
      })
      .strict(),
    z
      .object({
        ...base,
        operation: z.literal("cancel"),
        operationId: z.string().uuid(),
      })
      .strict(),
  ])
  .superRefine((request, context) => {
    if (request.operation !== "start") return;
    if (
      (request.brief !== undefined || request.management !== undefined) &&
      !["goals.create", "goals.edit"].includes(request.action)
    )
      context.addIssue({ code: "custom", message: "Management edits require a saved Goal action" });
    if (
      request.tokenBudget === null &&
      !["goals.edit", "goals.limits", "goal.limits"].includes(request.action)
    )
      context.addIssue({
        code: "custom",
        path: ["tokenBudget"],
        message: "Only delegated goal edits accept null to remove a cap",
      });
    const planningFields = [
      "taskId",
      "waitsFor",
      "blockerId",
      "blockerTaskId",
      "blockerReason",
      "blockerEvidence",
    ] as const;
    const required =
      request.action === "goals.dependencies"
        ? ["taskId", "waitsFor"]
        : request.action === "goals.blocker.add"
          ? ["blockerReason", "blockerEvidence"]
          : request.action === "goals.blocker.clear"
            ? ["blockerId"]
            : [];
    const allowed = [
      ...required,
      ...(request.action === "goals.blocker.add" ? ["blockerTaskId"] : []),
    ];
    if (
      required.some((key) => request[key as (typeof planningFields)[number]] === undefined) ||
      planningFields.some((key) => request[key] !== undefined && !allowed.includes(key))
    )
      context.addIssue({
        code: "custom",
        message: "Planning actions require explicit bounded fields",
      });
    const referenceFields = [request.reviewTitle, request.reviewTarget, request.reviewRole];
    if (
      request.action === "goals.reference"
        ? referenceFields.some((value) => value === undefined)
        : referenceFields.some((value) => value !== undefined)
    )
      context.addIssue({
        code: "custom",
        message: "Review registration requires explicit fields and action",
      });
    const questionFields = [
      request.questionId,
      request.questionRevision,
      request.workerEpoch,
      request.answer,
    ];
    if (
      request.action === "goals.answer"
        ? questionFields.some((value) => value === undefined)
        : questionFields.some((value) => value !== undefined)
    )
      context.addIssue({
        code: "custom",
        path: ["answer"],
        message: "Question answers require exact request identity and the goals.answer action",
      });
    if (["goal.limits", "goals.limits"].includes(request.action)) {
      if (
        request.expectedGoalId === null ||
        request.tokenBudget === undefined ||
        request.continuationLimits === undefined ||
        request.objective !== undefined ||
        request.text !== undefined
      )
        context.addIssue({
          code: "custom",
          message:
            "Limit edits require identity and explicit limits, without objective or checklist edits",
        });
    }
    if (
      request.action === "goal.limits" &&
      (request.expectedEntryRevision !== undefined ||
        request.expectedGoalRevision !== undefined ||
        request.expectedRegistryRevision !== undefined)
    )
      context.addIssue({
        code: "custom",
        message: "Current-goal limit edits are gated by goal and activation identity only",
      });
    if (request.action.startsWith("goal.") && request.expectedGoalId !== null) {
      if (
        request.expectedActivationId === undefined ||
        (request.action !== "goal.limits" && request.expectedGoalRevision === undefined)
      )
        context.addIssue({
          code: "custom",
          message: "Assigned mutations require activation and applicable goal revision",
        });
    } else if (
      request.expectedActivationId !== undefined ||
      request.expectedGoalRevision !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Activation fields belong to assigned goal mutations",
      });
    }
    if (!request.action.startsWith("goals.")) return;
    if (request.action === "goals.create") {
      if (request.expectedGoalId !== null || request.expectedEntryRevision !== undefined)
        context.addIssue({
          code: "custom",
          path: ["expectedGoalId"],
          message: "Create requires null goal identity",
        });
    } else if (
      request.expectedGoalId === null ||
      request.expectedEntryRevision === undefined ||
      request.expectedRegistryRevision !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["expectedEntryRevision"],
        message: "Existing delegated goals require identity and entry revision",
      });
    }
  });
const target = { agentId: id, workspaceId: id };
export const workflowsStatusRpc = defineRpc({
  name: "workflows_status",
  input: z
    .object({
      ...target,
      includeWorktrees: z.boolean().optional(),
      // The Goal whose full story the caller shows. List rows carry summaries.
      inspectGoalId: z.string().uuid().optional(),
    })
    .strict(),
  output: z
    .object({
      available: z.boolean(),
      sessionId: id.nullable(),
      runtimeEpoch: z.string().uuid().nullable(),
      snapshot: workflowSnapshotSchema.nullable(),
    })
    .strict(),
});
export const workflowsControlRpc = defineRpc({
  name: "workflows_control",
  input: z
    .object({
      ...target,
      expectedRuntimeEpoch: z.string().uuid(),
      request: workflowRequestSchema,
    })
    .strict(),
  output: z
    .object({
      snapshot: workflowSnapshotSchema,
      openedWorkspaceId: id.nullable(),
    })
    .strict(),
});
export const workflowsReviewRpc = defineRpc({
  name: "workflows_review",
  input: z
    .object({
      ...target,
      expectedRuntimeEpoch: z.string().uuid(),
      sessionId: id,
      serviceEpoch: z.string().uuid(),
      expectedGoalId: z.string().uuid(),
      expectedEntryRevision: z.number().int().positive(),
      referenceId: z.string().uuid(),
      question: z
        .object({
          questionId: z.string().min(1).max(128),
          questionRevision: z.number().int().positive(),
          workerEpoch: z.string().min(1).max(128),
        })
        .strict()
        .optional(),
    })
    .strict(),
  output: goalReviewPreviewSchema,
});
export type WorkflowSnapshot = z.infer<typeof workflowSnapshotSchema>;
export type WorkflowRequest = z.infer<typeof workflowRequestSchema>;

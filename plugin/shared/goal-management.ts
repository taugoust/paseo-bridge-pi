import { z } from "zod";

export const goalManagementSchema = z
  .object({
    repos: z.array(z.string().trim().min(1).max(4096)).max(50).optional(),
    priority: z.enum(["H", "M", "L"]).nullable().optional(),
    depends: z.array(z.string().uuid()).max(50).optional(),
    wait: z.string().datetime({ offset: true }).nullable().optional(),
    scheduled: z.string().datetime({ offset: true }).nullable().optional(),
    piAuto: z.boolean().optional(),
    linkedIssue: z.string().trim().min(1).max(4096).nullable().optional(),
  })
  .strict();
export type GoalManagement = z.infer<typeof goalManagementSchema>;

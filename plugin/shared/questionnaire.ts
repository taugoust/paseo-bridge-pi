import { z } from "zod";

const option = z
  .object({
    value: z.string().max(2000),
    label: z.string().max(2000),
    description: z.string().max(4000).optional(),
  })
  .strict();
const question = z
  .object({
    id: z.string().min(1).max(256),
    label: z.string().max(500).optional(),
    prompt: z.string().max(8000),
    background: z.string().max(2000).optional(),
    recommendation: z.string().max(256).optional(),
    attachmentIds: z
      .array(z.string().uuid())
      .max(8)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
    options: z.array(option).max(100),
    allowOther: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      value.recommendation === undefined ||
      value.options.some((option) => option.value === value.recommendation),
    "Recommendation must name an existing option",
  );
export const questionnaireInputSchema = z
  .object({ kind: z.literal("questionnaire"), questions: z.array(question).max(100) })
  .strict();
export const questionnaireAnswerSchema = z
  .object({
    kind: z.literal("questionnaire"),
    cancelled: z.boolean(),
    answers: z
      .array(
        z
          .object({
            id: z.string().min(1).max(256),
            value: z.string().max(2000),
            wasCustom: z.boolean(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

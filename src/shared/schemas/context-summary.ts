import { z } from 'zod';

export const contextSummaryTag = 'roc-context-summary';
export const contextDigestMessageId = 'roc-context-digest';

export const contextSummarySchema = z.object({
  goal: z.string(),
  facts: z.array(z.string()),
  decisions: z.array(z.string()),
  filesTouched: z.array(z.string()),
  toolEvidence: z.array(z.string()),
  verification: z.array(z.string()),
  openQuestions: z.array(z.string()),
  nextActions: z.array(z.string())
});

export const contextSummaryKeys = Object.keys(contextSummarySchema.shape);

export type ContextSummary = z.infer<typeof contextSummarySchema>;

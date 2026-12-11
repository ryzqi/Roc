/** Trusted executor rejection before any mutation; never infer this from tool output text. */
export class ToolEffectNotAppliedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ToolEffectNotAppliedError';
  }
}

/** Control boundary: uncertain effects must never become model-correctable tool feedback. */
export class ToolEffectReconciliationRequiredError extends Error {
  constructor(detail?: string, options?: ErrorOptions) {
    super(`agent_tool_effect_reconciliation_required${detail === undefined ? '' : `:${detail}`}`, options);
    this.name = 'ToolEffectReconciliationRequiredError';
  }
}

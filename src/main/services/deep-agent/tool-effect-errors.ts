/** Control boundary: uncertain effects must never become model-correctable tool feedback. */
export class ToolEffectReconciliationRequiredError extends Error {
  constructor(detail?: string, options?: ErrorOptions) {
    super(`agent_tool_effect_reconciliation_required${detail === undefined ? '' : `:${detail}`}`, options);
    this.name = 'ToolEffectReconciliationRequiredError';
  }
}

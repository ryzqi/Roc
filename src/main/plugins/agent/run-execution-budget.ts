export const defaultAgentRunTimeoutMs = 60 * 60 * 1000;

/** Owns the signal and timer that bound one active attempt sequence. */
export class AgentRunExecutionBudget {
  private readonly controller = new AbortController();
  private readonly timeout: ReturnType<typeof setTimeout>;
  private readonly parentSignal: AbortSignal;
  private readonly forwardParentAbort: () => void;
  private didTimeout = false;

  constructor(parentSignal: AbortSignal, timeoutMs = defaultAgentRunTimeoutMs) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new Error('agent_run_timeout_invalid');
    }
    this.parentSignal = parentSignal;
    this.forwardParentAbort = () => this.controller.abort(parentSignal.reason);
    if (parentSignal.aborted) this.forwardParentAbort();
    else parentSignal.addEventListener('abort', this.forwardParentAbort, {once: true});
    this.timeout = setTimeout(() => {
      this.didTimeout = true;
      this.controller.abort(new Error('agent_run_execution_budget_exceeded'));
    }, timeoutMs);
  }

  get signal(): AbortSignal { return this.controller.signal; }
  get timedOut(): boolean { return this.didTimeout; }

  dispose(): void {
    clearTimeout(this.timeout);
    this.parentSignal.removeEventListener('abort', this.forwardParentAbort);
  }
}

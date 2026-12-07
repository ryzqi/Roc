import type { ActiveChatRun, ChatStartRunRequest } from '../../../shared/types';
import type { PendingInterrupt } from './interrupt-projection';
import { mainResourceActivity, type ResourceActivity } from '../../services/resource-activity';

type ActiveRunMetadata = {
  request: ChatStartRunRequest;
  threadId: string | null;
};

type ActiveRunRegistration = ActiveRunMetadata & {
  abortController: AbortController;
  runId: string;
};

export type ActiveRunCancellation = {
  abortController: AbortController;
  metadata: ActiveRunMetadata;
};

export class AgentActiveRunLifecycle {
  private readonly activeRuns = new Set<string>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly metadata = new Map<string, ActiveRunMetadata>();
  private readonly pendingInterrupts = new Map<string, PendingInterrupt[]>();
  private readonly pendingRuns = new Map<string, Promise<void>>();
  private readonly admissions = new Map<AbortController, Promise<unknown>>();
  private readonly scheduledRuns = new Map<NodeJS.Timeout, () => void>();
  private readonly pendingReleases = new Map<string, () => void>();
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;

  constructor(
    private readonly onPendingRunRejected: (error: unknown, runId: string) => void | Promise<void>,
    private readonly activity: ResourceActivity = mainResourceActivity
  ) {}

  admit<T>(prepare: (controller: AbortController, handOff: () => void) => Promise<T>): Promise<T> {
    if (this.shuttingDown) return Promise.reject(new Error('agent_runtime_shutting_down'));
    const controller = new AbortController();
    // Register before invoking any preparation, including one that throws
    // synchronously. Shutdown keeps the database open until these calls unwind.
    const handOff = () => { this.admissions.delete(controller); };
    const admission = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return prepare(controller, handOff);
    }).finally(handOff);
    this.admissions.set(controller, admission);
    return admission;
  }

  activate(input: ActiveRunRegistration): void {
    if (this.shuttingDown) throw new Error('agent_runtime_shutting_down');
    this.activeRuns.add(input.runId);
    this.abortControllers.set(input.runId, input.abortController);
    this.metadata.set(input.runId, {
      request: input.request,
      threadId: input.threadId
    });
  }

  isActive(runId: string): boolean {
    return this.activeRuns.has(runId);
  }

  /** Stop owns the run until its pending execution settles and durable cleanup finishes. */
  isStopping(runId: string): boolean {
    return !this.activeRuns.has(runId) && this.abortControllers.has(runId);
  }

  hasPendingRun(runId: string): boolean {
    return this.pendingRuns.has(runId);
  }

  abort(runId: string, reason: unknown): void {
    this.abortControllers.get(runId)?.abort(reason);
  }

  async cancel(runId: string): Promise<ActiveRunCancellation | null> {
    if (!this.activeRuns.has(runId)) {
      return null;
    }
    const abortController = this.abortControllers.get(runId);
    if (abortController === undefined) {
      throw new Error('agent_run_abort_controller_missing');
    }
    const metadata = this.metadata.get(runId);
    if (metadata === undefined) {
      throw new Error('agent_run_metadata_missing');
    }
    this.activeRuns.delete(runId);
    abortController.abort();
    const pendingRun = this.pendingRuns.get(runId);
    if (pendingRun !== undefined) {
      await pendingRun;
    }
    return {
      abortController,
      metadata
    };
  }

  finish(runId: string): void {
    this.activeRuns.delete(runId);
    this.metadata.delete(runId);
    this.abortControllers.delete(runId);
    this.pendingInterrupts.delete(runId);
  }

  findActiveRun(threadId: string): ActiveChatRun | null {
    for (const runId of this.activeRuns) {
      const metadata = this.metadata.get(runId);
      if (metadata?.threadId !== threadId) {
        continue;
      }
      return {
        runId,
        threadId,
        status: this.pendingInterrupts.has(runId) ? 'waiting_user' : 'running'
      };
    }
    return null;
  }

  readPendingInterrupts(runId: string): PendingInterrupt[] | undefined {
    return this.pendingInterrupts.get(runId);
  }

  replacePendingInterrupts(runId: string, interrupts: readonly PendingInterrupt[]): void {
    if (interrupts.length === 0) {
      this.pendingInterrupts.delete(runId);
      return;
    }
    this.pendingInterrupts.set(runId, [...interrupts]);
  }

  trackPendingRun(runId: string, pendingRun: Promise<void>): void {
    if (this.shuttingDown) {
      void pendingRun.catch((error: unknown) => this.reportPendingFailure(error, runId));
      return;
    }
    if (this.pendingRuns.has(runId)) {
      throw new Error('agent_pending_run_already_tracked');
    }
    // Recovery owns the same pending slot. Resume/cancel/shutdown must also wait
    // for it, and a failure in the recovery boundary must not escape as a rejection.
    const observed = pendingRun.catch((error: unknown) => this.reportPendingFailure(error, runId))
      .finally(() => this.removePendingRun(runId, observed));
    this.pendingRuns.set(runId, observed);
    this.pendingReleases.set(runId, this.activity.begin('agent'));
  }

  private async reportPendingFailure(error: unknown, runId: string): Promise<void> {
    try {
      await this.onPendingRunRejected(error, runId);
    } catch {
      // The runtime records recovery failures itself; this is the final async boundary.
    }
  }

  schedule(runId: string, run: () => void | Promise<void>): void {
    if (this.shuttingDown) return;
    if (this.pendingRuns.has(runId)) throw new Error('agent_pending_run_already_tracked');
    // Own the queued start, execution and failure recovery as one pending run.
    // Both synchronous callback errors and async rejections cross this boundary.
    const pending = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.scheduledRuns.delete(timer);
        void Promise.resolve().then(() => {
          if (!this.shuttingDown) return run();
        }).then(resolve, reject);
      }, 0);
      this.scheduledRuns.set(timer, resolve);
    });
    this.trackPendingRun(runId, pending);
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise !== null) return this.shutdownPromise;
    this.shuttingDown = true;
    // Install the promise before abort listeners run; those can call shutdown again.
    const completion = Promise.withResolvers<void>();
    this.shutdownPromise = completion.promise;
    void this.finishShutdown().then(completion.resolve, completion.reject);
    return completion.promise;
  }

  private async finishShutdown(): Promise<void> {
    for (const [timer, settle] of this.scheduledRuns) {
      clearTimeout(timer);
      settle();
    }
    this.scheduledRuns.clear();

    // Make every run inactive before aborting it. executeRun then exits through
    // its cancellation guard instead of treating application shutdown as a failure.
    this.activeRuns.clear();
    this.pendingInterrupts.clear();
    for (const controller of this.admissions.keys()) {
      if (!controller.signal.aborted) controller.abort(new Error('agent_runtime_shutting_down'));
    }
    for (const abortController of this.abortControllers.values()) {
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('agent_runtime_shutdown'));
      }
    }

    await Promise.allSettled([...this.admissions.values(), ...this.pendingRuns.values()]);
    for (const release of this.pendingReleases.values()) release();
    this.pendingRuns.clear();
    this.pendingReleases.clear();
    this.abortControllers.clear();
    this.metadata.clear();
  }

  private removePendingRun(runId: string, pendingRun: Promise<void>): void {
    if (this.pendingRuns.get(runId) === pendingRun) {
      this.pendingRuns.delete(runId);
      this.pendingReleases.get(runId)?.();
      this.pendingReleases.delete(runId);
    }
  }
}

import type { ResourceActivity } from './resource-activity';

export type ResourceState = 'foreground_active' | 'background_busy' | 'background_idle' | 'memory_pressure';
export type ResourceBudgetSnapshot = Readonly<{ state: ResourceState; hidden: boolean; pressure: boolean }>;
export type ResearchProcessResourcePolicy = Readonly<{
  background: boolean;
  pressure: boolean;
  allowOvisOverlap?: boolean;
}>;
type Options = {
  activity: ResourceActivity;
  mainRssBudgetBytes: number;
  sampleMainRss: () => number;
  sampleOvisOverlap?: (signal: AbortSignal) => Promise<boolean>;
  setProcessPolicy: (policy: ResearchProcessResourcePolicy) => void;
  reclaimIdleDatabaseMemory: () => void;
  onState: (snapshot: ResourceBudgetSnapshot) => void;
  onError: (error: unknown) => void;
  sampleIntervalMs?: number;
  idleDelayMs?: number;
  reclaimCooldownMs?: number;
};

/** Renderer pressure reflects main RSS. Ovis admission also samples the host while work is pending. */
export class MainResourceBudget {
  private hidden = false;
  private pressure = false;
  private suspended = false;
  private started = false;
  private state: ResourceState = 'foreground_active';
  private sampleTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private unsubscribeOvis: (() => void) | null = null;
  private lastReclaimAt = -Infinity;
  private allowOvisOverlap = false;
  private hostProbe: AbortController | null = null;

  constructor(private readonly options: Options) {
    if (!Number.isFinite(options.mainRssBudgetBytes) || options.mainRssBudgetBytes <= 0) {
      throw new Error('main_rss_budget_invalid');
    }
  }

  snapshot(): ResourceBudgetSnapshot {
    return { state: this.state, hidden: this.hidden, pressure: this.pressure };
  }

  start(): void {
    if (this.started) throw new Error('resource_budget_already_started');
    this.started = true;
    this.unsubscribe = this.options.activity.subscribe(() => this.update());
    this.unsubscribeOvis = this.options.activity.subscribe(() => this.refreshHostCapacity(), 'ovis_document');
    this.sample();
    this.startSampling();
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.refreshHostCapacity();
  }

  refreshHostCapacity(): void {
    this.clearHostCapacity();
    this.sample();
  }

  suspend(): void {
    this.suspended = true;
    this.clearHostCapacity();
    if (this.started) this.publishPolicy();
    this.clearTimers();
  }

  resume(): void {
    if (!this.started) return;
    this.suspended = false;
    this.sample();
    this.startSampling();
  }

  stop(): void {
    this.started = false;
    this.clearHostCapacity();
    this.clearTimers();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeOvis?.();
    this.unsubscribeOvis = null;
    this.options.setProcessPolicy({ background: false, pressure: false });
  }

  sample(): void {
    if (!this.started || this.suspended) return;
    try {
      const rss = this.options.sampleMainRss();
      if (!Number.isFinite(rss) || rss < 0) throw new Error('main_rss_sample_invalid');
      // A 25% recovery margin prevents alternating admission policy around the budget.
      this.pressure = rss >= this.options.mainRssBudgetBytes ||
        (this.pressure && rss > this.options.mainRssBudgetBytes * 0.75);
    } catch (error) {
      this.clearHostCapacity();
      this.update();
      this.options.onError(error);
      return;
    }
    const checkHost = !this.hidden && !this.pressure && this.options.activity.isActive('ovis_document');
    if (!checkHost) this.clearHostCapacity();
    this.update();
    if (checkHost) void this.sampleHostCapacity();
  }

  private async sampleHostCapacity(): Promise<void> {
    if (!this.options.sampleOvisOverlap || this.hostProbe) return;
    const probe = new AbortController();
    this.hostProbe = probe;
    try {
      const allowed = await this.options.sampleOvisOverlap(probe.signal);
      if (!probe.signal.aborted) this.allowOvisOverlap = allowed === true;
    } catch (error) {
      if (!probe.signal.aborted) {
        this.allowOvisOverlap = false;
        this.options.onError(error);
      }
    } finally {
      if (this.hostProbe === probe) {
        this.hostProbe = null;
        this.publishPolicy();
      }
    }
  }

  private clearHostCapacity(): void {
    this.hostProbe?.abort();
    this.hostProbe = null;
    this.allowOvisOverlap = false;
  }

  private publishPolicy(): void {
    this.options.setProcessPolicy({
      background: this.hidden, pressure: this.pressure, allowOvisOverlap: this.allowOvisOverlap
    });
  }

  private update(): void {
    if (!this.started || this.suspended) return;
    const state: ResourceState = this.pressure ? 'memory_pressure' : !this.hidden ? 'foreground_active' :
      this.options.activity.busy ? 'background_busy' : 'background_idle';
    const changed = state !== this.state;
    this.state = state;
    // Admission only constrains future leases; it never aborts an admitted task.
    this.publishPolicy();
    if (changed) this.options.onState(this.snapshot());
    if (this.options.activity.busy || (!this.hidden && !this.pressure)) {
      if (this.idleTimer !== null) clearTimeout(this.idleTimer);
      this.idleTimer = null;
      return;
    }
    if (this.idleTimer !== null) return;
    const cooldown = Math.max(0, this.lastReclaimAt + (this.options.reclaimCooldownMs ?? 300_000) - performance.now());
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.started || this.suspended || this.options.activity.busy || (!this.hidden && !this.pressure)) return;
      this.lastReclaimAt = performance.now();
      try {
        this.options.reclaimIdleDatabaseMemory();
      } catch (error) {
        this.options.onError(error);
      }
    }, Math.max(this.options.idleDelayMs ?? 5000, cooldown));
    this.idleTimer.unref();
  }

  private startSampling(): void {
    if (this.sampleTimer !== null || this.suspended) return;
    this.sampleTimer = setInterval(() => this.sample(), this.options.sampleIntervalMs ?? 30_000);
    this.sampleTimer.unref();
  }

  private clearTimers(): void {
    if (this.sampleTimer !== null) clearInterval(this.sampleTimer);
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.sampleTimer = null;
    this.idleTimer = null;
  }
}

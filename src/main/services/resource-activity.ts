import { logError } from './errors';

export type ResourceActivityKind = 'capability' | 'agent' | 'research' | 'research_process' | 'ovis_document';

/** Count promised work without retaining requests, prompts, task IDs or their results. */
export class ResourceActivity {
  private readonly counts = new Map<ResourceActivityKind, number>();
  private readonly listeners = new Set<{ listener: () => void; kind?: ResourceActivityKind }>();
  private total = 0;

  get busy(): boolean {
    return this.total > 0;
  }

  isActive(kind: ResourceActivityKind): boolean {
    return this.counts.has(kind);
  }

  snapshot(): Readonly<{ total: number; counts: Partial<Record<ResourceActivityKind, number>> }> {
    return { total: this.total, counts: Object.fromEntries(this.counts) };
  }

  begin(kind: ResourceActivityKind): () => void {
    const previous = this.counts.get(kind) ?? 0;
    this.counts.set(kind, previous + 1);
    this.total += 1;
    if (previous === 0) this.changed(kind, this.total === 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.counts.get(kind) ?? 0) - 1;
      if (count === 0) this.counts.delete(kind);
      else this.counts.set(kind, count);
      this.total -= 1;
      if (count === 0) this.changed(kind, this.total === 0);
    };
  }

  subscribe(listener: () => void, kind?: ResourceActivityKind): () => void {
    const subscription = { listener, kind };
    this.listeners.add(subscription);
    return () => this.listeners.delete(subscription);
  }

  private changed(kind: ResourceActivityKind, overallChanged: boolean): void {
    for (const subscription of this.listeners) {
      if (subscription.kind === undefined ? !overallChanged : subscription.kind !== kind) continue;
      try {
        subscription.listener();
      } catch (error) {
        logError('Resource activity observer failed.', error, {
          service: 'resource-activity', eventName: 'resource.activity.observer_failed', metadata: { kind }
        });
      }
    }
  }
}

// Process-wide policy: detached jobs and ordinary Agent runs outlive their initiating IPC.
export const mainResourceActivity = new ResourceActivity();

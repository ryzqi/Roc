import type { EventSubscription, RocEventBus, RocEventEnvelope } from './types';

type EventHandler<TPayload = unknown> = (event: RocEventEnvelope<TPayload>) => void | Promise<void>;

type EventBusLogger = {
  error(message: string, metadata?: Record<string, unknown>): void;
};

type SubscriptionRecord = {
  type: string;
  handler: EventHandler;
  queue: Delivery[];
  active: Delivery | null;
  timedOut: boolean;
  closed: boolean;
};

type Delivery = {
  event: RocEventEnvelope;
  resolve(): void;
  reject(error: unknown): void;
  timer: NodeJS.Timeout | null;
  settled: boolean;
};

export type EventBusOptions = {
  /** Includes queue time, so concurrent publishers also have a bounded wait. */
  deliveryTimeoutMs?: number;
  /** Maximum unresolved deliveries for one subscriber, including its active handler. */
  maxPendingPerSubscription?: number;
};

export type EventBusStatus = {
  subscriptions: number;
  pendingDeliveries: number;
  activeHandlers: number;
  timedOutSubscriptions: number;
};

export class EventBus implements RocEventBus {
  private readonly subscriptions: SubscriptionRecord[] = [];
  private readonly deliveryTimeoutMs: number;
  private readonly maxPendingPerSubscription: number;

  constructor(private readonly logger: EventBusLogger, options: EventBusOptions = {}) {
    this.deliveryTimeoutMs = options.deliveryTimeoutMs ?? 5_000;
    this.maxPendingPerSubscription = options.maxPendingPerSubscription ?? 64;
    if (!Number.isSafeInteger(this.deliveryTimeoutMs) || this.deliveryTimeoutMs < 1 || this.deliveryTimeoutMs > 2_147_483_647) {
      throw new Error('event_bus_delivery_timeout_invalid');
    }
    if (!Number.isSafeInteger(this.maxPendingPerSubscription) || this.maxPendingPerSubscription < 1) {
      throw new Error('event_bus_queue_limit_invalid');
    }
  }

  async publish<TPayload>(event: RocEventEnvelope<TPayload>): Promise<void> {
    const failures: Error[] = [];
    const matchingSubscriptions = this.subscriptions.filter((subscription) => subscription.type === event.type);

    // Each subscriber owns its FIFO. A slow observer cannot delay starting another
    // subscriber, while publish still awaits delivery and reports every failure.
    const deliveries = await Promise.allSettled(matchingSubscriptions.map(subscription => this.enqueue(subscription, event)));
    for (const delivery of deliveries) {
      if (delivery.status === 'rejected') {
        const failure = delivery.reason instanceof Error ? delivery.reason : new Error(String(delivery.reason));
        failures.push(failure);
        try {
          this.logger.error('event_handler_failed', {
            eventType: event.type,
            source: event.source,
            errorMessage: failure.message
          });
        } catch {
          // Logging must not mask the delivery error or prevent other deliveries.
        }
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, 'event_publish_failed');
    }
  }

  subscribe<TPayload>(type: string, handler: EventHandler<TPayload>): EventSubscription {
    const record: SubscriptionRecord = {
      type,
      handler: handler as EventHandler,
      queue: [],
      active: null,
      timedOut: false,
      closed: false
    };
    this.subscriptions.push(record);
    return () => {
      const index = this.subscriptions.indexOf(record);
      if (index !== -1) {
        this.subscriptions.splice(index, 1);
      }
      record.closed = true;
      const failure = {error: new Error('event_subscription_closed')};
      if (record.active !== null) this.settle(record.active, failure);
      for (const delivery of record.queue.splice(0)) this.settle(delivery, failure);
    };
  }

  getStatus(): EventBusStatus {
    return {
      subscriptions: this.subscriptions.length,
      pendingDeliveries: this.subscriptions.reduce((count, record) => count + record.queue.length +
        (record.active !== null && !record.active.settled ? 1 : 0), 0),
      activeHandlers: this.subscriptions.filter(record => record.active !== null).length,
      timedOutSubscriptions: this.subscriptions.filter(record => record.timedOut).length
    };
  }

  private enqueue(subscription: SubscriptionRecord, event: RocEventEnvelope): Promise<void> {
    if (subscription.closed) return Promise.reject(new Error('event_subscription_closed'));
    if (subscription.timedOut) return Promise.reject(new Error('event_handler_unavailable'));
    if (subscription.queue.length + (subscription.active === null ? 0 : 1) >= this.maxPendingPerSubscription) {
      return Promise.reject(new Error('event_handler_queue_full'));
    }
    return new Promise<void>((resolve, reject) => {
      const delivery: Delivery = {event, resolve, reject, timer: null, settled: false};
      delivery.timer = setTimeout(() => this.expire(subscription, delivery), this.deliveryTimeoutMs);
      subscription.queue.push(delivery);
      this.startNext(subscription);
    });
  }

  private startNext(subscription: SubscriptionRecord): void {
    if (subscription.closed || subscription.active !== null) return;
    const delivery = subscription.queue.shift();
    if (delivery === undefined) return;
    subscription.active = delivery;
    let result: void | Promise<void>;
    try {
      result = subscription.handler(delivery.event);
    } catch (error) {
      this.complete(subscription, delivery, {error});
      return;
    }
    void Promise.resolve(result).then(
      () => this.complete(subscription, delivery, null),
      error => this.complete(subscription, delivery, {error})
    );
  }

  private expire(subscription: SubscriptionRecord, delivery: Delivery): void {
    if (delivery.settled) return;
    this.settle(delivery, {error: new Error('event_handler_timeout')});
    if (subscription.active === delivery) {
      // A deadline does not cancel JavaScript or prove the handler had no effects.
      // Keep its slot until it really settles; never pile new calls onto a hung one.
      subscription.timedOut = true;
      for (const queued of subscription.queue.splice(0)) {
        this.settle(queued, {error: new Error('event_handler_unavailable')});
      }
      return;
    }
    const index = subscription.queue.indexOf(delivery);
    if (index !== -1) subscription.queue.splice(index, 1);
  }

  private complete(subscription: SubscriptionRecord, delivery: Delivery, failure: {error: unknown} | null): void {
    this.settle(delivery, failure);
    subscription.active = null;
    subscription.timedOut = false;
    this.startNext(subscription);
  }

  private settle(delivery: Delivery, failure: {error: unknown} | null): void {
    if (delivery.settled) return;
    delivery.settled = true;
    if (delivery.timer !== null) clearTimeout(delivery.timer);
    delivery.timer = null;
    if (failure === null) delivery.resolve();
    else delivery.reject(failure.error);
  }
}

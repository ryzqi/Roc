import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { searchBudgetSchema, searchProviderIdSchema, searchUsageSchema,
  type SearchBudget, type SearchProviderId } from '../../../../shared/search';
import { RocDomainError } from '../../errors';
import { quotaPeriod } from './quota-reset';

const amountSchema = z.number().finite().nonnegative();
const identifierSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const reservationInputSchema = z.object({
  providerId: searchProviderIdSchema,
  quotaGroup: z.string().regex(/^[a-z_]+:default$/),
  credentialId: z.uuid().nullable(),
  requestType: z.enum(['search', 'read', 'credential_test', 'academic', 'paper_acquisition']),
  estimatedUsage: amountSchema,
  budget: searchBudgetSchema,
  runId: identifierSchema.nullable().default(null)
}).strict();
export type UsageReservationInput = z.input<typeof reservationInputSchema>;
const usageRecordSchema = reservationInputSchema.omit({budget: true}).extend({
  id: z.uuid(), bucketId: z.string().regex(/^[a-f0-9]{64}$/),
  usageUnit: searchBudgetSchema.shape.unit,
  requestedAt: z.iso.datetime(), completedAt: z.iso.datetime().nullable(),
  state: z.enum(['reserved', 'dispatched', 'completed']),
  accountedUsage: amountSchema, actualUsage: amountSchema.nullable(),
  success: z.boolean().nullable()
}).strict();
export type UsageReservation = z.infer<typeof usageRecordSchema>;
const bucketSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/), providerId: searchProviderIdSchema,
  quotaGroup: z.string().regex(/^[a-z_]+:default$/),
  unit: searchBudgetSchema.shape.unit, period: searchBudgetSchema.shape.period,
  periodStart: z.iso.datetime(), used: amountSchema, lastUpdatedAt: z.iso.datetime()
}).strict();

function bucketIdentity(providerId: SearchProviderId, quotaGroup: string, unit: SearchBudget['unit'], periodStart: string): string {
  return createHash('sha256').update(JSON.stringify([providerId, quotaGroup, unit, periodStart])).digest('hex');
}

const rounded = (value: number): number => Math.round(value * 1_000_000_000) / 1_000_000_000;
const reservedAmount = (value: number): number => Math.ceil(value * 1_000_000_000) / 1_000_000_000;

const accountingSchema = z.object({schemaVersion: z.literal(1),
  buckets: z.array(bucketSchema), records: z.array(usageRecordSchema)
}).strict().superRefine((value, context) => {
  const buckets = new Map(value.buckets.map(bucket => [bucket.id, bucket]));
  if (buckets.size !== value.buckets.length || new Set(value.records.map(record => record.id)).size !== value.records.length) {
    context.addIssue({code: 'custom', message: 'Duplicate accounting identity.'});
  }
  const dimensions = new Map<string, string>();
  const retainedCharges = new Map<string, number>();
  for (const bucket of value.buckets) {
    const dimension = `${bucket.unit}:${bucket.period}`;
    const previous = dimensions.get(bucket.quotaGroup);
    if (bucket.quotaGroup !== `${bucket.providerId}:default` ||
        bucket.id !== bucketIdentity(bucket.providerId, bucket.quotaGroup, bucket.unit, bucket.periodStart) ||
        quotaPeriod(bucket.period, Date.parse(bucket.periodStart)).start !== bucket.periodStart ||
        (previous !== undefined && previous !== dimension)) {
      context.addIssue({code: 'custom', message: 'Invalid accounting bucket identity or period.'});
    }
    dimensions.set(bucket.quotaGroup, dimension);
  }
  for (const record of value.records) {
    const bucket = buckets.get(record.bucketId);
    if (bucket === undefined) {
      context.addIssue({code: 'custom', message: 'Missing accounting bucket.'});
      continue;
    }
    if (record.providerId !== bucket.providerId || record.quotaGroup !== bucket.quotaGroup ||
        record.usageUnit !== bucket.unit || quotaPeriod(bucket.period, Date.parse(record.requestedAt)).start !== bucket.periodStart) {
      context.addIssue({code: 'custom', message: 'Accounting record belongs to a different bucket.'});
    }
    if (record.state === 'completed') {
      if (record.completedAt === null || record.success === null ||
          (record.actualUsage !== null && record.accountedUsage !== reservedAmount(record.actualUsage)) ||
          (record.actualUsage === null && record.accountedUsage !== 0 && record.accountedUsage !== record.estimatedUsage)) {
        context.addIssue({code: 'custom', message: 'Inconsistent completed accounting record.'});
      }
    } else if (record.completedAt !== null || record.success !== null || record.actualUsage !== null ||
        record.accountedUsage !== record.estimatedUsage) {
      context.addIssue({code: 'custom', message: 'Inconsistent pending accounting record.'});
    }
    retainedCharges.set(bucket.id, rounded((retainedCharges.get(bucket.id) ?? 0) + record.accountedUsage));
  }
  for (const bucket of value.buckets) {
    // Finished rows may be pruned, but the aggregate must still cover every retained charge.
    if (bucket.used < (retainedCharges.get(bucket.id) ?? 0)) {
      context.addIssue({code: 'custom', message: 'Accounting bucket understates retained charges.'});
    }
  }
});
type Accounting = z.infer<typeof accountingSchema>;
export type SearchUsageSnapshot = z.infer<typeof searchUsageSchema>['providers'][number];

function quotaError(code: string, message: string): RocDomainError {
  return new RocDomainError({code, message, category: 'validation', retryable: false});
}

/**
 * One main-process owner persists each reservation before a request may leave Roc.
 * Synchronous read/atomic replace has no await gap, including calls queued together.
 * Interrupted reservations remain charged, since the supplier may have processed them.
 */
export class QuotaManager {
  private readonly path: string;
  private readonly ownedReservations = new Set<string>();

  constructor(private readonly configDir: string, private readonly now: () => number = Date.now) {
    this.path = join(configDir, 'search-usage.json');
  }

  initialize(): void {
    if (existsSync(this.path)) { this.read(); return; }
    this.write({schemaVersion: 1, buckets: [], records: []});
  }

  async reserve(request: UsageReservationInput): Promise<UsageReservation> {
    const parsed = reservationInputSchema.safeParse(request);
    if (!parsed.success || parsed.data.quotaGroup !== `${parsed.data.providerId}:default`) {
      throw quotaError('search_usage_invalid', '搜索预算请求无效。');
    }
    const input = parsed.data;
    const state = this.read();
    const bucket = this.bucket(state, input.providerId, input.quotaGroup, input.budget);
    // Precision is bounded to a billionth of the displayed unit; no fractional overflow is forgiven.
    const estimated = reservedAmount(input.estimatedUsage);
    if (rounded(bucket.used + estimated) > input.budget.localHardLimit) {
      throw quotaError('search_local_budget_exhausted', '此搜索账户已达到 Roc 本地免费预算上限。');
    }
    const timestamp = new Date(this.now()).toISOString();
    const {budget: _budget, ...details} = input;
    const reservation: UsageReservation = {...details, estimatedUsage: estimated,
      id: randomUUID(), bucketId: bucket.id, usageUnit: input.budget.unit,
      requestedAt: timestamp, completedAt: null, state: 'reserved',
      accountedUsage: estimated, actualUsage: null, success: null};
    bucket.used = rounded(bucket.used + estimated);
    bucket.lastUpdatedAt = timestamp;
    state.records.push(reservation);
    this.write(state);
    this.ownedReservations.add(reservation.id);
    return structuredClone(reservation);
  }

  async markDispatched(reservationId: string): Promise<void> {
    const state = this.read();
    const reservation = this.reservation(state, reservationId);
    if (reservation.state === 'completed') throw quotaError('search_usage_completed', '此搜索预算请求已完成。');
    if (reservation.state === 'dispatched') return;
    reservation.state = 'dispatched';
    this.write(state);
  }

  async complete(reservationId: string, outcome: {dispatched: boolean; success: boolean; actualUsage?: number}): Promise<void> {
    if (outcome.actualUsage !== undefined && (!Number.isFinite(outcome.actualUsage) || outcome.actualUsage < 0)) {
      throw quotaError('search_usage_invalid', '搜索用量无效。');
    }
    const state = this.read();
    const reservation = this.reservation(state, reservationId);
    if (reservation.state === 'completed') return;
    // A timeout, crash or abort after dispatch cannot prove that the upstream request was free.
    const definitelyUnsent = !outcome.dispatched && reservation.state === 'reserved' && this.ownedReservations.has(reservation.id);
    const actualUsage = definitelyUnsent ? 0 : outcome.actualUsage;
    const accounted = actualUsage === undefined ? reservation.accountedUsage :
      reservedAmount(actualUsage);
    const bucket = state.buckets.find(item => item.id === reservation.bucketId)!;
    bucket.used = rounded(Math.max(0, bucket.used + accounted - reservation.accountedUsage));
    bucket.lastUpdatedAt = new Date(this.now()).toISOString();
    reservation.accountedUsage = accounted;
    reservation.actualUsage = definitelyUnsent ? null : outcome.actualUsage ?? null;
    reservation.success = outcome.success;
    reservation.completedAt = bucket.lastUpdatedAt;
    reservation.state = 'completed';
    this.write(state);
    this.ownedReservations.delete(reservation.id);
  }

  snapshot(providerId: SearchProviderId, quotaGroup: string, budget: SearchBudget): SearchUsageSnapshot {
    const state = this.read();
    const bucket = this.bucket(state, providerId, quotaGroup, budget);
    return {providerId, quotaGroup, periodStart: bucket.periodStart, estimatedUsed: bucket.used,
      localHardLimit: budget.localHardLimit, estimatedRemaining: Math.max(0, rounded(budget.localHardLimit - bucket.used)),
      unit: budget.unit, providerConfirmedRemaining: null, providerConfirmedAt: null};
  }

  records(providerId?: SearchProviderId): UsageReservation[] {
    return this.read().records.filter(record => providerId === undefined || record.providerId === providerId);
  }

  private bucket(state: Accounting, providerId: SearchProviderId, quotaGroup: string, budget: SearchBudget): Accounting['buckets'][number] {
    if (quotaGroup !== `${providerId}:default`) throw quotaError('search_quota_group_invalid', '搜索账户预算组无效。');
    const previous = state.buckets.find(bucket => bucket.providerId === providerId && bucket.quotaGroup === quotaGroup);
    if (previous !== undefined && (previous.unit !== budget.unit || previous.period !== budget.period)) {
      throw quotaError('search_budget_contract_changed', '搜索预算单位或周期与已有用量不一致。');
    }
    const periodStart = quotaPeriod(budget.period, this.now()).start;
    const id = bucketIdentity(providerId, quotaGroup, budget.unit, periodStart);
    let bucket = state.buckets.find(item => item.id === id);
    if (bucket === undefined) {
      bucket = {id, providerId, quotaGroup, unit: budget.unit, period: budget.period,
        periodStart, used: 0, lastUpdatedAt: new Date(this.now()).toISOString()};
      state.buckets.push(bucket);
    }
    return bucket;
  }

  private reservation(state: Accounting, id: string): UsageReservation {
    const record = state.records.find(item => item.id === id);
    if (record === undefined) throw quotaError('search_usage_missing', '搜索预算预留不存在。');
    return record;
  }

  private read(): Accounting {
    try {
      const parsed = accountingSchema.safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
      if (parsed.success) return parsed.data;
    } catch { /* Do not include file contents or raw parser errors in diagnostics. */ }
    throw quotaError('search_usage_corrupt', '搜索用量记录缺失或损坏；已暂停搜索预算调用。');
  }

  private write(state: Accounting): void {
    const parsed = accountingSchema.safeParse(state);
    if (!parsed.success) throw quotaError('search_usage_invalid', '搜索用量记录无效。');
    // Totals remain durable while the recent per-request view stays bounded.
    const completed = state.records.filter(record => record.state === 'completed');
    const keep = new Set(completed.slice(-2000).map(record => record.id));
    state.records = state.records.filter(record => record.state !== 'completed' || keep.has(record.id));
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      mkdirSync(this.configDir, {recursive: true});
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, `${JSON.stringify(state)}\n`, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, this.path);
    } catch {
      throw quotaError('search_usage_write_failed', '搜索用量无法持久化；未获准发送新请求。');
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporary, {force: true});
    }
  }
}

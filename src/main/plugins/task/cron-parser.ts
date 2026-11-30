import { Cron } from 'croner';
import { RocDomainError } from '../../services/errors';

const fieldBounds = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7]
] as const;
const numericSegment = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/u;
const maxMinutesToScan = 366 * 24 * 60;
const maxCachedCronJobs = 64;
const timezoneOffsetSampleIntervalMs = 6 * 60 * 60 * 1000;
const cronJobCache = new Map<string, Cron>();

export function validateCronExpression(expression: string): void {
  getCronJob(expression);
}

export function computeNextCronRunAt(expression: string, after: Date = new Date()): string {
  const candidate = new Date(after.getTime());
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1);

  try {
    const job = getCronJob(expression);
    let cursor = new Date(after.getTime());
    while (true) {
      const next = job.nextRun(cursor);
      if (next === null) {
        throw invalidCron();
      }

      const iterationOffset =
        (next.getTime() - candidate.getTime()) / 60_000 - positiveTimezoneOffsetIncreaseMinutes(candidate, next);
      if (iterationOffset >= maxMinutesToScan) {
        throw invalidCron();
      }
      // Local setters select the first occurrence in a fall-back overlap, as the minute scan did.
      const localMinute = new Date(next);
      if (localMinute.setSeconds(0, 0) === next.getTime() && job.match(next)) {
        return next.toISOString();
      }
      cursor = next;
    }
  } catch (error) {
    if (error instanceof RocDomainError) {
      throw error;
    }
    throw invalidCron();
  }
}

function getCronJob(expression: string): Cron {
  const cachedJob = cronJobCache.get(expression);
  if (cachedJob !== undefined) {
    cronJobCache.delete(expression);
    cronJobCache.set(expression, cachedJob);
    return cachedJob;
  }

  let job: Cron;
  try {
    // Omit timezone to follow the host and leave scheduling to Roc's durable task queue.
    job = new Cron(normalizeCronerExpression(expression), {
      mode: '5-part',
      domAndDow: true,
      paused: true
    });
  } catch {
    throw invalidCron();
  }
  cronJobCache.set(expression, job);
  if (cronJobCache.size > maxCachedCronJobs) {
    const oldestExpression = cronJobCache.keys().next().value;
    if (oldestExpression !== undefined) {
      cronJobCache.get(oldestExpression)?.stop();
      cronJobCache.delete(oldestExpression);
    }
  }
  return job;
}

function normalizeCronerExpression(expression: string): string {
  const fields = expression.trim().split(/\s+/u);
  if (fields.length !== fieldBounds.length) throw invalidCron();

  // Roc's five fields allow numeric values, lists, ranges and steps.
  // Croner owns expansion, matching and calculating the next occurrence.
  return fieldBounds.map(([min, max], index) =>
    fields[index]!.split(',').map(segment => normalizeCronSegment(segment, min, max)).join(',')
  ).join(' ');
}

function normalizeCronSegment(segment: string, min: number, max: number): string {
  const match = numericSegment.exec(segment);
  if (match === null) throw invalidCron();
  const [, range = '', step] = match;
  if (step !== undefined && (Number(step) < Math.max(1, min) || Number(step) > max)) {
    throw invalidCron();
  }
  if (range === '*') return segment;

  const [start = NaN, end] = range.split('-').map(Number);
  if (start < min || start > max || (end !== undefined && (end < start || end > max))) {
    throw invalidCron();
  }
  // Legacy expressions such as 5/5 matched the single value 5.
  return end === undefined ? range : segment;
}

function positiveTimezoneOffsetIncreaseMinutes(start: Date, end: Date): number {
  // Reconstruct the original minute scan's iteration count without scanning every minute. A
  // fall-back setter step advances UTC by one minute plus the timezone offset increase; spring
  // gaps change the local label but do not add elapsed UTC minutes.
  let previousOffset = start.getTimezoneOffset();
  let increase = 0;
  for (
    let timestamp = start.getTime() + timezoneOffsetSampleIntervalMs;
    timestamp < end.getTime();
    timestamp += timezoneOffsetSampleIntervalMs
  ) {
    const offset = new Date(timestamp).getTimezoneOffset();
    if (offset > previousOffset) {
      increase += offset - previousOffset;
    }
    previousOffset = offset;
  }

  const finalOffset = end.getTimezoneOffset();
  if (finalOffset > previousOffset) {
    increase += finalOffset - previousOffset;
  }
  return increase;
}

function invalidCron(): RocDomainError {
  return new RocDomainError({
    code: 'background_task_cron_invalid',
    message: 'Cron 表达式无效。',
    category: 'validation',
    retryable: true,
    userAction: '请使用五段标准 cron 表达式，例如 0 9 * * *。'
  });
}

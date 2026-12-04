#!/usr/bin/env node

import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

const filters = new Map();
const options = new Set(['level', 'service', 'component', 'pluginId', 'source', 'eventName',
  'traceId', 'requestId', 'runId', 'threadId', 'since', 'grep', 'data-root']);
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 2) {
  const [option, value] = args.slice(index, index + 2);
  if (!option.startsWith('--') || !options.has(option.slice(2))) throw new Error(`Unsupported filter: ${option}.`);
  if (value === undefined) throw new Error(`Missing value for ${option}.`);
  filters.set(option.slice(2), value);
}

const root = filters.get('data-root') ?? process.env.ROC_DATA_ROOT ?? join(homedir(), '.roc');
filters.delete('data-root');
const since = filters.has('since') ? Date.parse(filters.get('since')) : null;
if (Number.isNaN(since)) throw new Error('--since requires a valid date.');
const grep = filters.get('grep');
filters.delete('since');
filters.delete('grep');

const archivePattern = /^app\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d+))?\.jsonl(?:\.gz)?$/u;

async function logFiles(directory) {
  let entries;
  try {
    entries = await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  // A just-compressed archive may briefly exist in both forms.
  const names = new Set(entries);
  const archives = entries.flatMap(name => {
    const match = archivePattern.exec(name);
    if (!match || (name.endsWith('.gz') && names.has(name.slice(0, -3)))) return [];
    return [{ name, timestamp: match[1], sequence: Number(match[2] ?? 0) }];
  });
  archives.sort((left, right) => left.timestamp.localeCompare(right.timestamp) || left.sequence - right.sequence);
  return [...archives.map(({ name }) => name), ...(names.has('app.jsonl') ? ['app.jsonl'] : [])]
    .map(name => join(directory, name));
}

async function* readLogs(file) {
  const reader = createReadStream(file);
  const input = file.endsWith('.gz') ? createGunzip() : reader;
  const decompression = input === reader ? null : pipeline(reader, input).catch(error => error);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      try {
        const value = JSON.parse(line);
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) yield value;
      } catch {
        // Ignore individual incomplete or malformed lines.
      }
    }
    const error = await decompression;
    if (error) throw error;
  } finally {
    reader.destroy();
    if (input !== reader) input.destroy();
  }
}

let unreadable = 0;

async function* readDirectory(directory) {
  for (const path of await logFiles(directory)) {
    try {
      yield* readLogs(path);
    } catch (error) {
      // Compression may have replaced a listed plain archive before it was opened.
      if (error.code === 'ENOENT' && archivePattern.test(basename(path)) && !path.endsWith('.gz')) {
        try {
          yield* readLogs(`${path}.gz`);
          continue;
        } catch (compressedError) {
          error = compressedError;
        }
      }
      unreadable += 1;
      console.error(`Could not read ${path} (${error.code ?? error.name}).`);
    }
  }
}

async function* mergeLogs(first, second) {
  try {
    let left = await first.next();
    let right = await second.next();
    while (!left.done || !right.done) {
      const takeLeft = right.done || (!left.done &&
        String(left.value.timestamp ?? left.value.createdAt) <= String(right.value.timestamp ?? right.value.createdAt));
      if (takeLeft) {
        yield left.value;
        left = await first.next();
      } else {
        yield right.value;
        right = await second.next();
      }
    }
  } finally {
    await Promise.allSettled([first.return(), second.return()]);
  }
}

let matches = 0;
for await (const log of mergeLogs(readDirectory(join(root, 'plugin-data', 'logs')), readDirectory(join(root, 'logs')))) {
  const timestamp = log.timestamp ?? log.createdAt;
  const message = typeof log.message === 'string' ? log.message : '';
  if (since !== null && !(Date.parse(timestamp) >= since)) continue;
  if (grep !== undefined && !message.includes(grep)) continue;
  const fields = { ...log, service: log.service ?? log.pluginId, source: log.source ?? 'main',
    runId: log.runId ?? log.metadata?.runId, threadId: log.threadId ?? log.metadata?.threadId,
    traceId: log.traceId ?? log.metadata?.traceId, requestId: log.requestId ?? log.metadata?.requestId };
  if ([...filters].some(([key, value]) => fields[key] !== value)) continue;
  matches += 1;
  const lines = [`[${timestamp}] ${String(log.level).toUpperCase()} ${message}`];
  for (const [key, label] of [['eventName', 'Event'], ['service', 'Service'], ['pluginId', 'Plugin'],
    ['traceId', 'TraceID'], ['requestId', 'RequestID'], ['runId', 'RunID'], ['threadId', 'ThreadID'],
    ['durationMs', 'Duration (ms)']]) {
    if (fields[key] !== undefined) lines.push(`  ${label}: ${fields[key]}`);
  }
  if (log.error) lines.push(`  Error: ${log.error.code} - ${log.error.message}`);
  if (log.schemaVersion === 1 && log.metadata !== undefined) lines.push(`  Metadata: ${JSON.stringify(log.metadata)}`);
  if (!process.stdout.write(lines.join('\n') + '\n\n')) await once(process.stdout, 'drain');
}
console.log(`Found ${matches} matching logs.`);
if (unreadable > 0) process.exitCode = 1;

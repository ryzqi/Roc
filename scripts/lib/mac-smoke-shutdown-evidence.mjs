import {readFileSync} from 'node:fs';

/** Read only the disposable smoke log. A forced close may cut its last record in half. */
export function macSmokeShutdownEvidence(child, logPath) {
  const result = {exitCode: child.exitCode, signal: child.signalCode, completed: false,
    failures: [], workerExits: 0, unreadableRecords: 0, logError: null};
  let raw;
  try {raw = readFileSync(logPath, 'utf8');}
  catch (error) {
    result.logError = error?.code ?? 'shutdown_log_unavailable';
    return result;
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let record;
    try {record = JSON.parse(line);}
    catch {result.unreadableRecords++; continue;}
    if (record?.eventName === 'app.shutdown.completed') result.completed = true;
    if (record?.eventName === 'app.shutdown.failed') {
      result.failures.push({error: record.error, phase: record.metadata?.phase, causes: record.metadata?.causes});
    }
    if (record?.pluginId === '@roc/plugin-research' && record.eventName === 'research.query_worker.exit') result.workerExits++;
  }
  return result;
}

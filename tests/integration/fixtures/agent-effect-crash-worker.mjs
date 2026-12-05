import { writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openFaultRuntime, streamedResponse } from './agent-fault-runtime.mjs';

const [bundle, root, boundary] = process.argv.slice(2);
const api = await import(pathToFileURL(bundle).href);
let calls = 0;
const fixture = openFaultRuntime(api, root, async () => {
  if (++calls > 1) throw new Error('fixture_advanced_past_crash_boundary');
  return streamedResponse({write: true});
});
function stopAtBoundary(lease) {
  // Freeze this exact synchronous store boundary until the parent delivers SIGKILL.
  // No rejection/finally handler, SQLite close, or later graph checkpoint can run.
  writeSync(1, `${JSON.stringify({boundary, lease})}\n`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error('fixture_crash_boundary_unexpectedly_resumed');
}
const markStarted = fixture.effectStore.markStarted.bind(fixture.effectStore);
fixture.effectStore.markStarted = lease => {
  if (boundary === 'reserved') stopAtBoundary(lease);
  markStarted(lease);
  if (boundary === 'in_progress') stopAtBoundary(lease);
};
const recordReceipt = fixture.effectStore.recordReceipt.bind(fixture.effectStore);
fixture.effectStore.recordReceipt = (lease, receipt) => {
  if (boundary === 'published_before_receipt' && receipt.phase === 'published') stopAtBoundary(lease);
  recordReceipt(lease, receipt);
  if (boundary === `receipt_${receipt.phase}`) stopAtBoundary(lease);
};
const finishSuccess = fixture.effectStore.finishSuccess.bind(fixture.effectStore);
fixture.effectStore.finishSuccess = (lease, result) => {
  finishSuccess(lease, result);
  if (boundary === 'succeeded') stopAtBoundary(lease);
};
fixture.eventBus.subscribe('agent.run.failed', event => {
  writeSync(2, `${JSON.stringify(event.payload)}\n`);
  process.exitCode = 1;
});
await fixture.runtime.startRun({input: 'Write written once to result.txt.', mode: 'chat', taskSource: 'workbench',
  workspacePath: `${root}/workspace`, enabledCapabilities: {mcpServers: [], skills: []}});

import { readFileSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { openFaultRuntime, streamedResponse, streamedModelResponse } from './agent-fault-runtime.mjs';

const [bundle, root, boundary, modelPath] = process.argv.slice(2);
const api = await import(pathToFileURL(bundle).href);
const modelIdentity = modelPath ? JSON.parse(readFileSync(modelPath, 'utf8')) : undefined;
const pending = new Map();
if (modelIdentity) createInterface({input: process.stdin}).on('line', line => {
  const {id, response} = JSON.parse(line);
  pending.get(id)?.resolve(response);
  pending.delete(id);
});
let calls = 0;
const fixture = openFaultRuntime(api, root, async (_url, init) => {
  const request = JSON.parse(init.body);
  if (modelIdentity) {
    const id = randomUUID(), reply = Promise.withResolvers();
    pending.set(id, reply);
    writeSync(1, JSON.stringify({type: 'model_request', id, body: request}) + '\n');
    return streamedModelResponse(await reply.promise);
  }
  if (++calls > 2) throw new Error('fixture_advanced_past_crash_boundary');
  // 先执行真实组选择；不把不可见的旧写工具直接塞进模型回复。
  if (!request.tools.some(tool => tool.function.name === 'write_file')) return streamedResponse({select: true});
  return streamedResponse({write: true});
}, {modelIdentity});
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
await fixture.runtime.startRun({input: modelIdentity
  ? 'Write exactly written once (no newline) to /workspace/result.txt using write_file. Do not read it before writing. If write_file is not visible, first select the authoring group with select_tools. After a successful write, finish without another tool call.'
  : 'Write written once to result.txt.', mode: 'chat', taskSource: 'workbench',
  workspacePath: `${root}/workspace`, enabledCapabilities: {mcpServers: [], skills: []}});

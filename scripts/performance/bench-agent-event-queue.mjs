// Producer burst microbenchmark, not end-to-end model latency. Pass another
// checkout's queue source to compare the exact same workload across revisions.
import assert from 'node:assert/strict';
import { importTypeScriptModule } from '../lib/bundle-ts.mjs';

const source = process.argv[2] ?? 'src/main/plugins/agent/chat-run-event-queue.ts';
const { createChatRunEventQueue } = await importTypeScriptModule(source, { platform: 'node' });
const count = 32_768;
const chunk = '研';
const event = {type: 'assistant_block', runId: 'bench', block: {kind: 'text', blockId: 'text', phase: 'delta', text: chunk}};
async function sample() {
  const queue = createChatRunEventQueue();
  const start = performance.now();
  for (let i = 0; i < count; i++) assert.equal(queue.push(event), true);
  queue.close();
  let chars = 0;
  for await (const entry of queue) chars += entry.block.text.length;
  assert.equal(chars, count * chunk.length);
  return performance.now() - start;
}

await sample();
const samples = [];
for (let i = 0; i < 7; i++) samples.push(await sample());
console.log(JSON.stringify({node: process.version, source, chunks: count, input: 'one Chinese character per delta',
  samplesMs: samples, medianMs: [...samples].sort((a,b) => a-b)[3]}, null, 2));

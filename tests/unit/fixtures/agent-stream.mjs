import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {adaptDeepAgentStream} = await importTypeScriptModule(
  'src/main/services/deep-agent/stable-agent-stream.ts', {platform:'node', tempDir:'.runtime/tmp'});

export function adaptStream(source) {
  return adaptDeepAgentStream(source, {projectToolOutput: ({output}) => output});
}

// Match the public stream modes used by the Roc executor.
export async function streamAgent(graph, input, config = {}) {
  return adaptStream(await graph.stream(input, {
    ...config, streamMode: ['messages', 'updates', 'tasks'], subgraphs: true
  }));
}

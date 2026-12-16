import { SystemMessage } from '@langchain/core/messages';
import { createMemoryMiddleware } from 'deepagents';
import { createMiddleware } from 'langchain';
import { z } from 'zod';
import type { RocCompositeBackend } from './backend';
import { memorySection } from './framework-capability-middleware';

// Keep the checkpoint key separate from writable chats and compatible with existing plans.
const planMemoryStateSchema = z.object({
  roc_plan_memory_contents: z.record(z.string(), z.string()).optional()
});

export function createRocPlanReadOnlyMemoryMiddleware(input: {
  backend: RocCompositeBackend;
  memorySources: readonly string[];
}) {
  const sources = [...input.memorySources];
  return createMiddleware({
    name: 'RocPlanReadOnlyMemoryMiddleware',
    stateSchema: planMemoryStateSchema,
    beforeAgent: async (state, runtime) => {
      if (state.roc_plan_memory_contents !== undefined) return;
      // Native memory skips empty files and accepts legacy responses. Plans require
      // explicit V2 success and distinguish an empty snapshot from a missing source.
      const empty: Record<string, string> = {};
      const backend: RocCompositeBackend = Object.create(input.backend);
      backend.downloadFiles = async paths => {
        const [file] = await input.backend.downloadFiles(paths);
        if (file?.error !== null || file.content === null) {
          return [{ path: paths[0], content: null, error: 'file_not_found' }];
        }
        if (!file.content.length) empty[paths[0]] = '';
        return [file];
      };
      const load = createMemoryMiddleware({ backend, sources }).beforeAgent;
      if (typeof load !== 'function') throw new Error('framework_memory_loader_missing');
      const loaded = await load({ messages: state.messages, memoryContents: undefined, files: undefined }, runtime);
      return { roc_plan_memory_contents: { ...empty, ...loaded?.memoryContents } };
    },
    wrapModelCall: async (request, handler) => {
      const section = memorySection(sources, request.state.roc_plan_memory_contents ?? {},
        'Plan Mode memory is read-only context. Do not update memory or call write/edit tools in Plan Mode.');
      const { content } = request.systemMessage;
      return handler({
        ...request,
        systemMessage: new SystemMessage({
          ...request.systemMessage.toDict().data,
          content: typeof content === 'string' ? `${content}\n\n${section}` : [...content, { type: 'text', text: section }]
        })
      });
    }
  });
}

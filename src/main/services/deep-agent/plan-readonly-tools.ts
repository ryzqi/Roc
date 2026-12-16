import { createMiddleware } from 'langchain';
import { z } from 'zod';
import type { RocCompositeBackend } from './backend';
import { createMemoryContextAdapter, injectMemorySection, memorySection } from './memory-context';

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
      const context = createMemoryContextAdapter(input.backend, sources, 'plan');
      return { roc_plan_memory_contents: await context.load({ messages: state.messages, memoryContents: undefined, files: undefined }, runtime) };
    },
    wrapModelCall: async (request, handler) => {
      const section = memorySection(sources, request.state.roc_plan_memory_contents ?? {},
        'Plan Mode memory is read-only context. Do not update memory or call write/edit tools in Plan Mode.');
      return handler({
        ...request,
        systemMessage: injectMemorySection(request.systemMessage, section, { kind: 'append' })
      });
    }
  });
}

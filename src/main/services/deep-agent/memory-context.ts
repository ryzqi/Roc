import { SystemMessage } from '@langchain/core/messages';
import { createMemoryMiddleware } from 'deepagents';
import type { RocCompositeBackend } from './backend';

export function memorySection(sources: readonly string[], contents: Record<string, string>, guidance: string): string {
  const sections = sources.flatMap(path => contents[path] === undefined ? [] : [`${path}\n${contents[path]}`]);
  return ['<agent_memory>', sections.join('\n\n') || '(No memory loaded)', '</agent_memory>', '', guidance].join('\n');
}

/** Replace native guidance without changing the framework's cache metadata. */
export function injectMemorySection(
  systemMessage: SystemMessage,
  section: string,
  content: SystemMessage['content'] | undefined
): SystemMessage {
  const block = Array.isArray(content) ? content.at(-1) : undefined;
  if (!Array.isArray(content) || block?.type !== 'text') throw new Error('framework_memory_block_missing');
  return new SystemMessage({...systemMessage.toDict().data,
    content: [...content.slice(0, -1), {...block, text: section}]});
}

export function createMemoryContextAdapter(backend: RocCompositeBackend, sources: readonly string[]) {
  const framework = createMemoryMiddleware({ backend, sources: [...sources], addCacheControl: true });
  const load = framework.beforeAgent;
  if (typeof load !== 'function') throw new Error('framework_memory_loader_missing');
  return {
    framework,
    async load(state: Parameters<typeof load>[0], runtime: Parameters<typeof load>[1]) {
      const loaded = await load({ ...state, memoryContents: undefined }, runtime);
      return loaded?.memoryContents ?? {};
    }
  };
}

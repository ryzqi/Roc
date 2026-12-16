import { SystemMessage } from '@langchain/core/messages';
import { createMemoryMiddleware } from 'deepagents';
import type { RocCompositeBackend } from './backend';

export function memorySection(sources: readonly string[], contents: Record<string, string>, guidance: string): string {
  const sections = sources.flatMap(path => contents[path] === undefined ? [] : [`${path}\n${contents[path]}`]);
  return ['<agent_memory>', sections.join('\n\n') || '(No memory loaded)', '</agent_memory>', '', guidance].join('\n');
}

/** 保留消息元数据；可写模式只替换原生文本，不改其缓存策略。 */
export function injectMemorySection(
  systemMessage: SystemMessage,
  section: string,
  injection: { kind: 'append' } | { kind: 'replace-native'; content: SystemMessage['content'] | undefined }
): SystemMessage {
  let content: SystemMessage['content'];
  if (injection.kind === 'append') {
    const original = systemMessage.content;
    content = typeof original === 'string' ? `${original}\n\n${section}` : [...original, { type: 'text', text: section }];
  } else {
    const blocks = injection.content;
    const block = Array.isArray(blocks) ? blocks.at(-1) : undefined;
    if (!Array.isArray(blocks) || block?.type !== 'text') throw new Error('framework_memory_block_missing');
    content = [...blocks.slice(0, -1), { ...block, text: section }];
  }
  return new SystemMessage({ ...systemMessage.toDict().data, content });
}

/** 原生 loader 负责读取与异常处理；Plan 仅规范化 V2 成功和空文件。 */
export function createMemoryContextAdapter(
  backend: RocCompositeBackend,
  sources: readonly string[],
  mode: 'writable' | 'plan'
) {
  const empty: Record<string, string> = {};
  const loadingBackend: RocCompositeBackend = mode === 'plan' ? Object.create(backend) : backend;
  if (mode === 'plan') {
    loadingBackend.downloadFiles = async paths => {
      const [file] = await backend.downloadFiles(paths);
      if (file?.error !== null || file.content === null) {
        return [{ path: paths[0], content: null, error: 'file_not_found' }];
      }
      if (!file.content.length) empty[paths[0]] = '';
      return [file];
    };
  }
  const framework = createMemoryMiddleware({ backend: loadingBackend, sources: [...sources], addCacheControl: mode === 'writable' });
  const load = framework.beforeAgent;
  if (typeof load !== 'function') throw new Error('framework_memory_loader_missing');
  return {
    framework,
    async load(state: Parameters<typeof load>[0], runtime: Parameters<typeof load>[1]) {
      const loaded = await load({ ...state, memoryContents: undefined }, runtime);
      return { ...empty, ...loaded?.memoryContents };
    }
  };
}

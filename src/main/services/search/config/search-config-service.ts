import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { searchSettingsSaveRequestSchema, type SearchConfig, type SearchSettingsSaveRequest } from '../../../../shared/search';
import { RocDomainError } from '../../errors';
import type { RocPaths } from '../../paths';
import { createDefaultSearchConfig } from './search-config-defaults';
import { parseSearchConfig } from './search-config-schema';

export class SearchConfigService {
  private readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly paths: Pick<RocPaths, 'configDir'>) {
    this.path = join(paths.configDir, 'search-config.json');
  }

  async initialize(): Promise<void> {
    await this.serialize(async () => {
      await mkdir(this.paths.configDir, {recursive: true});
      try {
        await readFile(this.path);
      } catch (error) {
        if (!isMissing(error)) throw storageError();
        await this.write(createDefaultSearchConfig());
      }
      await this.read();
    });
  }

  async get(): Promise<SearchConfig> {
    return this.serialize(() => this.read());
  }

  /** One owner serializes all policy and credential metadata mutations. */
  async update(mutator: (current: SearchConfig) => SearchConfig | Promise<SearchConfig>): Promise<SearchConfig> {
    return this.serialize(async () => {
      const current = await this.read();
      const next = parseSearchConfig(await mutator(structuredClone(current)));
      next.revision = current.revision + 1;
      await this.write(next);
      return structuredClone(next);
    });
  }

  async saveSettings(request: SearchSettingsSaveRequest): Promise<SearchConfig> {
    const parsed = searchSettingsSaveRequestSchema.safeParse(request);
    if (!parsed.success) throw new RocDomainError({code: 'search_settings_invalid',
      message: '搜索设置参数无效。', category: 'validation', retryable: false});
    return this.update(current => {
      if (parsed.data.revision !== current.revision) throw new RocDomainError({code: 'search_settings_conflict',
        message: '搜索设置已更改，请刷新后重试。', category: 'validation', retryable: false});
      for (const [id, patch] of Object.entries(parsed.data.providers)) {
        const providerId = id as keyof typeof current.providers;
        current.providers[providerId] = {...current.providers[providerId], ...patch};
      }
      return current;
    });
  }

  private async read(): Promise<SearchConfig> {
    let bytes: string;
    try { bytes = await readFile(this.path, 'utf8'); } catch { throw storageError(); }
    let input: unknown;
    try { input = JSON.parse(bytes); } catch {
      throw new RocDomainError({code: 'search_config_invalid', message: '搜索配置 JSON 损坏。',
        category: 'validation', retryable: false, userAction: '请检查 search-config.json；原文件保持不变。'});
    }
    return parseSearchConfig(input);
  }

  private async write(config: SearchConfig): Promise<void> {
    const valid = parseSearchConfig(config);
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(`${JSON.stringify(valid, null, 2)}\n`, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, this.path);
    } catch {
      await rm(temporary, {force: true}).catch(() => undefined);
      throw storageError();
    }
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
function storageError(): RocDomainError {
  return new RocDomainError({code: 'search_config_storage_failed', message: '无法读取或保存搜索配置。',
    category: 'internal', retryable: false});
}

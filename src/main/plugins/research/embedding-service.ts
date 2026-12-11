import { createHash, randomUUID } from 'node:crypto';
import type { ResearchEmbeddingConfig, ResearchEmbeddingConfigSaveRequest, ResearchKnowledgeDocument, ResearchKnowledgeDocumentUpsertRequest,
  ResearchKnowledgeSearchRequest, ResearchKnowledgeSearchResult } from '../../../shared/types';
import type { RocPluginContext } from '../../kernel/types';
import { RocDomainError } from '../../services/errors';
import { AbortableSemaphore } from '../../services/abortable-semaphore';
import { researchEmbeddingConfigSaveRequestSchema } from '../../../shared/schemas/research';
import type { OpenAICompatibleEmbeddingClient } from './embedding-client';
import { normalizeEmbeddingBlob } from './embedding-vectors';
import type { EmbeddingConfigRow, KnowledgeSourceWrite, ResearchKnowledgeRepository } from './knowledge-repository';
import type {ResearchRerankerService} from './reranker-service';
import type { ResearchReadonlySearchService } from './readonly-search-service';
import type {ResearchProcessingTrace} from './processing-trace';
import {knowledgeSourceEmbeddingInputs, type KnowledgeEmbeddingInput} from './knowledge-source-plan';
import type {ScientificEmbeddingIdentity} from './scientific-index-repository';
import {embedTokenBatches, embeddingCacheVersion, embeddingBatchDefaults, type EmbeddingBatchPolicy, type CompletedEmbedding} from './embedding-batches';
import {isScientificQueryTimeout} from './scientific-query-budget';

const maxSharedDerivedEmbeddingBatches = 32;
type SharedEmbeddingBatch = {controller: AbortController; result: Promise<Buffer[]>; readers: number};
type EmbeddingTask = { configId: string | null; controller: AbortController; promise: Promise<unknown> };
/** A successful vector may be reused only within one unified search. No result or failure is persisted here. */
export type ResearchQueryVectorMemo = Map<string, Buffer>;
export type ResearchKnowledgeSearchOptions = {
  queryVectors?: ResearchQueryVectorMemo;
  excludeDocumentIds?: readonly string[];
};
export type ResearchEmbeddingReceipt = { configId: string; revision: number } | null;
export type PreparedKnowledgeEmbeddings = {
  identity: ScientificEmbeddingIdentity | null; chunks: KnowledgeEmbeddingInput[]; vectors: Buffer[];
};

export class ResearchEmbeddingService {
  private readonly tasks = new Set<EmbeddingTask>();
  private readonly sharedDerivedBatches = new Map<string, SharedEmbeddingBatch>();
  private readonly requests = new AbortableSemaphore(2, 'research_embedding_cancelled');
  private closed = false;

  constructor(private readonly knowledge: ResearchKnowledgeRepository, private readonly client: OpenAICompatibleEmbeddingClient,
    private readonly context: Pick<RocPluginContext, 'secrets' | 'logger'>,
    private readonly reranker?: ResearchRerankerService,
    private readonly readonlyQueries?: Pick<ResearchReadonlySearchService, 'search' | 'shutdown'>,
    private readonly batchPolicy: EmbeddingBatchPolicy = embeddingBatchDefaults) {}

  async listConfigs(): Promise<ResearchEmbeddingConfig[]> {
    const rows = this.knowledge.listEmbeddingConfigRows();
    return await Promise.all(rows.map(async (row) => await this.config(row)));
  }

  async saveConfig(request: ResearchEmbeddingConfigSaveRequest): Promise<ResearchEmbeddingConfig> {
    this.requireOpen();
    /**
     * 先校验，再探测，最后落盘（P10）。
     *
     * 校验必须排在探测前面：一个拼错的 baseUrl / 空的 model 应该当场报「字段不合法」，
     * 而不是先发一次注定失败的 HTTP 请求再把网络错误当成结论。
     *
     * 维度未指定时（`null`），用一次真实嵌入量出来。先探后存是有意的顺序：探测失败就该
     * 保存失败。存一份维度不明的配置比报错更糟——索引器会拿着一个错数字跑完整个项目，
     * 然后每一片向量都对不上。
     */
    const parsed = researchEmbeddingConfigSaveRequestSchema.parse(request);
    const dimensions =
      parsed.dimensions === null ? await this.probeDimensions(parsed) : parsed.dimensions;
    const normalized = researchEmbeddingConfigSaveRequestSchema.parse({ ...parsed, dimensions });
    const previous = this.knowledge.listEmbeddingConfigRows().find((row) => row.id === normalized.id);
    const reuse = previous !== undefined && (await this.readRecoverableKey(previous)) === normalized.apiKey;
    const key = reuse ? previous.api_key_secret_key : `research.embedding.${randomUUID()}`;
    try {
      if (!reuse) await this.context.secrets.set(key, normalized.apiKey);
      this.knowledge.saveEmbeddingConfig(normalized, key);
    } catch (error) {
      if (!reuse) {
        try { this.context.secrets.clear(key); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'research_embedding_config_save_failed'); }
      }
      throw error;
    }
    const saved = this.knowledge.listEmbeddingConfigRows().find((row) => row.id === normalized.id);
    if (saved === undefined) throw new Error('research_embedding_config_missing_after_save');
    if (previous !== undefined && saved.revision !== previous.revision) {
      for (const task of this.tasks) if (task.configId === normalized.id) task.controller.abort();
    }
    if (!reuse && previous !== undefined) {
      try { this.context.secrets.clear(previous.api_key_secret_key); }
      catch { this.context.logger.warn('Unused research embedding credential could not be removed.', { configId: normalized.id }); }
    }
    return await this.config(saved);
  }

  async upsertFromSource(input: KnowledgeSourceWrite, sourceMetadata: Record<string, unknown> = {}, signal?: AbortSignal): Promise<ResearchKnowledgeDocument> {
    this.requireOpen();
    if (input.embeddingPolicy !== 'none' && input.embeddingPolicy !== 'selected') {
      throw new Error('research_knowledge_embedding_policy_invalid');
    }
    const document = this.knowledge.upsertKnowledgeDocument({
      id: input.id, projectId: input.projectId, sourceType: input.sourceType, sourceId: input.sourceId,
      title: input.title, content: input.content, chunks: input.chunks, embeddingConfigId: null
    }, sourceMetadata);
    if (input.embeddingPolicy === 'none') return document;
    const selected = this.select(null);
    if (selected === null) return document;
    await this.embedDocument(document.id, selected.id, signal);
    return document;
  }

  async upsertDocument(request: ResearchKnowledgeDocumentUpsertRequest, signal?: AbortSignal): Promise<ResearchKnowledgeDocument> {
    this.requireOpen();
    const row = this.select(request.embeddingConfigId);
    return await this.task(row?.id ?? null, signal, async (active) => {
      this.requireActive(active);
      if (row !== null) this.knowledge.requireEmbeddingConfig(row.id, row.revision);
      const document = this.knowledge.upsertKnowledgeDocument(request);
      if (row !== null) await this.embedChunks(request.id, row, active, this.documentTrace(request.id, row));
      return document;
    });
  }

  selectedConfiguration(id: string | null): ResearchEmbeddingReceipt {
    const row = this.select(id);
    return row === null ? null : { configId: row.id, revision: row.revision };
  }

  /** Derived SQL consumers must join the same policy-bound cache namespace used by embedTexts. */
  selectedCache(inputVersion: string): (NonNullable<ResearchEmbeddingReceipt> & {inputVersion: string}) | null {
    const row = this.select(null);
    return row === null ? null : {configId: row.id, revision: row.revision, inputVersion: this.cacheVersion(row, inputVersion)};
  }

  selectedIdentity(id: string | null): ScientificEmbeddingIdentity | null {
    const row = this.select(id);
    return row === null ? null : {configId: row.id, revision: row.revision, model: row.model, dimensions: row.dimensions};
  }

  /** Stage source vectors before a live-index transaction; no knowledge chunk is replaced here. */
  async prepareSource(input: KnowledgeSourceWrite, metadata: Record<string, unknown>, identity: ScientificEmbeddingIdentity | null,
    signal?: AbortSignal, trace?: ResearchProcessingTrace): Promise<PreparedKnowledgeEmbeddings> {
    const chunks = knowledgeSourceEmbeddingInputs(input, metadata);
    return {identity, chunks, vectors: identity === null ? [] : await this.embedInputs(
      chunks.map(chunk => ({text: chunk.embeddingInput, version: chunk.inputVersion})), identity, signal, trace)};
  }

  /** The source owner calls this within its publication transaction, after inserting the same source plan. */
  commitPrepared(prepared: PreparedKnowledgeEmbeddings): void {
    if (prepared.identity === null) {
      if (prepared.vectors.length) throw new Error('research_embedding_chunk_count_mismatch');
      return;
    }
    this.knowledge.storeChunkEmbeddings({configId: prepared.identity.configId, configRevision: prepared.identity.revision,
      chunks: prepared.chunks, vectors: prepared.vectors});
  }

  async embedInputs(inputs: Array<{text: string; version: string}>, identity: ScientificEmbeddingIdentity,
    signal?: AbortSignal, trace?: ResearchProcessingTrace): Promise<Buffer[]> {
    this.requireOpen();
    const row = this.knowledge.requireEmbeddingConfig(identity.configId, identity.revision);
    if (row.model !== identity.model || row.dimensions !== identity.dimensions) throw new Error('research_embedding_config_changed');
    return await this.task(row.id, signal, async active => {
      const grouped = new Map<string, Array<{text: string; hash: string}>>();
      const indexed = inputs.map(input => ({...input, hash: createHash('sha256').update(input.text).digest('hex')}));
      for (const input of indexed) {
        const group = grouped.get(input.version) ?? [];
        group.push(input);
        grouped.set(input.version, group);
      }
      const vectors = new Map<string, Map<string, Buffer>>();
      for (const [version, group] of grouped) {
        const cacheVersion=this.cacheVersion(row,version);
        const blobs = this.knowledge.cachedEmbeddings(row.id, row.revision, cacheVersion, group.map(input => input.hash));
        const missing = [...new Map(group.filter(input => !blobs.has(input.hash)).map(input => [input.hash, input.text]))];
        const values=await this.embedMissing(missing.map(([,text])=>text),row,active,completed=>{
          this.knowledge.cacheEmbeddings(row.id,row.revision,cacheVersion,
            completed.map(value=>missing[value.index]![0]),completed.map(value=>value.vector));
        }, trace, 2);
        missing.forEach(([hash],index)=>blobs.set(hash,values[index]!));
        this.requireActive(active); this.knowledge.requireEmbeddingConfig(row.id, row.revision);
        vectors.set(version, blobs);
      }
      this.requireActive(active); this.knowledge.requireEmbeddingConfig(row.id, row.revision);
      return indexed.map(input => vectors.get(input.version)!.get(input.hash)!);
    });
  }

  /** Derived consumers share the provider, versioned cache and credential boundary without becoming raw evidence. */
  async embedTexts(texts: string[], inputVersion: string | null, signal?: AbortSignal, cacheCurrent?: (inputHash: string) => boolean): Promise<{configId: string; revision: number; vectors: number[][]}> {
    this.requireOpen();
    const row = this.select(null);
    if (row === null) throw new Error('请先在检索设置中配置并启用嵌入模型。');
    return await this.task(row.id, signal, async active => {
      const hashes = texts.map(text => createHash('sha256').update(text).digest('hex'));
      const cacheVersion=inputVersion===null ? null : this.cacheVersion(row,inputVersion);
      const blobs = inputVersion === null ? new Map<string, Buffer>()
        : this.knowledge.cachedEmbeddings(row.id, row.revision, cacheVersion!, hashes);
      const missing = new Map<string, string>();
      texts.forEach((text, index) => {
        if (!blobs.has(hashes[index]!)) missing.set(hashes[index]!, text);
      });
      const inputs = [...missing];
      const produce = (requestSignal: AbortSignal) => this.embedMissing(inputs.map(([,text])=>text),row,requestSignal,
        cacheVersion===null ? undefined : completed=>{
          const current = completed.filter(value => cacheCurrent?.(inputs[value.index]![0]) ?? true);
          this.knowledge.cacheEmbeddings(row.id,row.revision,cacheVersion,
            current.map(value=>inputs[value.index]![0]),current.map(value=>value.vector));
        });
      // Source-sensitive cache guards are per operation. Never share them, or unversioned probes.
      const values = cacheVersion !== null && cacheCurrent === undefined && inputs.length > 0
        ? await this.joinDerivedBatch(row.id, cacheVersion, inputs, active, produce)
        : await produce(active);
      inputs.forEach(([hash],index)=>blobs.set(hash,values[index]!));
      this.requireActive(active);
      this.knowledge.requireEmbeddingConfig(row.id, row.revision);
      const vectors = hashes.map(hash => {
        const blob = blobs.get(hash)!;
        return Array.from({length: blob.length / 4}, (_, index) => blob.readFloatLE(index * 4));
      });
      return {configId: row.id, revision: row.revision, vectors};
    });
  }

  private async joinDerivedBatch(configId: string, cacheVersion: string, inputs: readonly [string, string][],
    signal: AbortSignal, produce: (signal: AbortSignal) => Promise<Buffer[]>): Promise<Buffer[]> {
    this.requireActive(signal);
    // Policy, provider model, configuration revision and dimensions are part of cacheVersion.
    const key = createHash('sha256').update(JSON.stringify([cacheVersion, inputs.map(([hash]) => hash)])).digest('hex');
    let batch = this.sharedDerivedBatches.get(key);
    if (batch === undefined) {
      if (this.sharedDerivedBatches.size >= maxSharedDerivedEmbeddingBatches) return await produce(signal);
      const controller = new AbortController();
      const owned: SharedEmbeddingBatch = {controller, readers: 0, result: this.task(configId, controller.signal, produce)};
      const forget = () => {
        if (this.sharedDerivedBatches.get(key) === owned) this.sharedDerivedBatches.delete(key);
      };
      void owned.result.then(forget, forget);
      this.sharedDerivedBatches.set(key, owned);
      batch = owned;
    }
    batch.readers++;
    try {
      return await waitForDerivedBatch(batch.result, signal);
    } finally {
      if (--batch.readers === 0 && this.sharedDerivedBatches.get(key) === batch) {
        this.sharedDerivedBatches.delete(key);
        batch.controller.abort();
      }
    }
  }

  async embedDocument(documentId: string, configId: string | null, signal?: AbortSignal, trace?: ResearchProcessingTrace): Promise<ResearchEmbeddingReceipt> {
    this.requireOpen();
    const row = this.select(configId);
    return await this.task(row?.id ?? null, signal, async (active) => {
      this.requireActive(active);
      this.knowledge.knowledgeDocument(documentId);
      if (row === null) return null;
      await this.embedChunks(documentId, row, active, this.documentTrace(documentId, row, trace));
      return { configId: row.id, revision: row.revision };
    });
  }

  private documentTrace(documentId: string, row: EmbeddingConfigRow, supplied?: ResearchProcessingTrace): ResearchProcessingTrace {
    const trace = supplied ?? this.knowledge.processing.trace({trace_id: `embedding:${randomUUID()}`,
      ...this.knowledge.processingContext(documentId)});
    trace.bind({embedding_config_revision: `${row.id}:${row.revision}`});
    return trace;
  }

  private async embedChunks(documentId: string, row: EmbeddingConfigRow, signal: AbortSignal, trace: ResearchProcessingTrace): Promise<void> {
    const chunks = this.knowledge.knowledgeChunks(documentId);
    await trace.run('embedding', async () => await this.embedChunksImpl(chunks, row, signal, trace),
      {inputCount: chunks.length, unit: 'vectors'}, count => count);
  }

  private async embedChunksImpl(chunks: ReturnType<ResearchKnowledgeRepository['knowledgeChunks']>, row: EmbeddingConfigRow,
    signal: AbortSignal, trace: ResearchProcessingTrace): Promise<number> {
    const version=this.cacheVersion(row,chunks[0]?.inputVersion ?? 'raw-chunk-v1');
    const hashes=chunks.map(chunk=>{
      const hash=createHash('sha256').update(chunk.content).digest('hex');
      if(hash!==chunk.contentHash) throw new Error('research_knowledge_source_corrupt');
      return createHash('sha256').update(chunk.embeddingInput).digest('hex');
    }, trace);
    const byHash=this.knowledge.cachedEmbeddings(row.id,row.revision,version,hashes);
    const missing=new Map<string,string>();
    chunks.forEach((chunk,index)=>{
      if(!byHash.has(hashes[index]!)) missing.set(hashes[index]!,chunk.embeddingInput);
    });
    const inputs=[...missing.entries()];
    const byInputHash=new Map(chunks.map((chunk,index)=>[hashes[index]!,chunk]));
    const values=await this.embedMissing(inputs.map(([,text])=>text),row,signal,completed=>{
      const completedHashes=completed.map(value=>inputs[value.index]![0]);
      this.knowledge.cacheChunkEmbeddings({configId:row.id,configRevision:row.revision,version,hashes:completedHashes,
        chunks:completedHashes.map(hash=>byInputHash.get(hash)!),vectors:completed.map(value=>value.vector)});
    });
    inputs.forEach(([hash],index)=>byHash.set(hash,values[index]!));
    this.requireActive(signal);
    this.knowledge.storeChunkEmbeddings({configId:row.id,configRevision:row.revision,chunks,
      vectors:hashes.map(hash=>byHash.get(hash)!),cache:{version,hashes}});
    return chunks.length;
  }

  private cacheVersion(row: EmbeddingConfigRow, inputVersion: string): string {
    return embeddingCacheVersion({configId:row.id,revision:row.revision,model:row.model,dimensions:row.dimensions},
      inputVersion,this.batchPolicy);
  }

  private async embedMissing(texts: string[], row: EmbeddingConfigRow, signal: AbortSignal,
    onComplete?: (completed: CompletedEmbedding[]) => void, trace?: ResearchProcessingTrace,
    concurrency: 1 | 2 = 1): Promise<Buffer[]> {
    const requireCurrent = () => {this.knowledge.requireEmbeddingConfig(row.id, row.revision); this.requireActive(signal);};
    return await embedTokenBatches(texts, row.dimensions, async (batch, active) => {
      const acquire = () => this.requests.acquire(active);
      const release = trace ? await trace.run('embedding_wait', acquire) : await acquire();
      try {
        active.throwIfAborted(); requireCurrent();
        const send = async () => {
          const apiKey = await this.apiKey(row);
          active.throwIfAborted(); requireCurrent();
          return await this.client.embed({config: await this.config(row, true), apiKey, texts: batch, signal: active});
        };
        return trace ? await trace.run('embedding_request', send, {inputCount: batch.length, unit: 'vectors'},
          result => result.length) : await send();
      } finally {release();}
    }, signal, requireCurrent, this.batchPolicy, onComplete, concurrency);
  }

  /** Scientific search uses the same token budgets, cancellation and credential boundary as generic search. */
  async queryVector(query: string, identity: ScientificEmbeddingIdentity, signal: AbortSignal,
    queryVectors?: ResearchQueryVectorMemo): Promise<{
    blob: Buffer | null; degradation: 'timeout' | 'network' | 'rate_limit' | 'provider_unavailable' | null
  }> {
    this.requireOpen();
    const row = this.knowledge.requireEmbeddingConfig(identity.configId, identity.revision);
    if (row.model !== identity.model || row.dimensions !== identity.dimensions) throw new Error('research_embedding_config_changed');
    return await this.task(row.id, signal, async active => {
      try {
        const blob = await this.getQueryVector(query, row, active, queryVectors);
        this.knowledge.requireEmbeddingConfig(row.id, row.revision); this.requireActive(active);
        return {blob, degradation: null};
      } catch (error) {
        this.knowledge.requireEmbeddingConfig(row.id, row.revision); this.requireActive(active);
        const degradation = transientEmbeddingFailure(error);
        if (degradation === null) throw error;
        return {blob: null, degradation};
      }
    });
  }

  private async getQueryVector(query: string, row: EmbeddingConfigRow, signal: AbortSignal,
    queryVectors?: ResearchQueryVectorMemo): Promise<Buffer> {
    this.requireActive(signal);
    this.knowledge.requireEmbeddingConfig(row.id, row.revision);
    const key = queryVectors === undefined ? undefined : JSON.stringify([this.cacheVersion(row, 'query-transport-v1'), query]);
    const cached = key === undefined ? undefined : queryVectors?.get(key);
    if (cached !== undefined) return cached;
    const [blob] = await this.embedMissing([query],row,signal);
    this.requireActive(signal);
    this.knowledge.requireEmbeddingConfig(row.id, row.revision);
    if (key !== undefined) queryVectors!.set(key, blob!);
    return blob!;
  }

  async search(request: ResearchKnowledgeSearchRequest, signal?: AbortSignal,
    callerSignal: AbortSignal | undefined = signal, options?: ResearchKnowledgeSearchOptions): Promise<ResearchKnowledgeSearchResult> {
    this.requireOpen();
    const row = this.select(request.embeddingConfigId);
    return await this.task(row?.id ?? null, signal, async (active) => {
      this.requireActive(active);
      const assertConfig = () => {if (row !== null) this.knowledge.requireEmbeddingConfig(row.id, row.revision);};
      const recoverDeadline = (error: unknown) => callerSignal !== undefined && !callerSignal.aborted &&
        active.aborted && isScientificQueryTimeout(active.reason) &&
        (error === active.reason || isScientificQueryTimeout(error));
      const search = async (input: Parameters<ResearchKnowledgeRepository['searchKnowledge']>[0], readSignal = active) => {
        this.requireActive(readSignal);
        const scopedInput = options?.excludeDocumentIds?.length ? {...input, excludedDocumentIds: options.excludeDocumentIds} : input;
        const result = this.readonlyQueries === undefined ? this.knowledge.searchKnowledge(scopedInput) :
          await this.readonlyQueries.search(scopedInput, readSignal);
        assertConfig(); this.requireActive(readSignal);
        return result;
      };
      const finish = async (result: ResearchKnowledgeSearchResult) => {
        if (request.rerank === 'none') return result;
        const started = performance.now();
        try {
          this.requireActive(active);
          const ranked = this.reranker === undefined ? {scores: null, receipt: {
            status: 'config_missing' as const, model: null, configHash: null, elapsedMs: 0
          }} : await this.reranker.rank(request.query,
            this.knowledge.searchCandidates(result).map(hit => `Document: ${hit.title}\n${hit.content.slice(0, 6000)}`), active);
          assertConfig(); this.requireActive(active);
          return this.knowledge.applyRerank(result, ranked.scores, ranked.receipt);
        } catch (error) {
          assertConfig();
          if (!recoverDeadline(error)) throw error;
          this.requireActive(callerSignal!);
          return this.knowledge.applyRerank(result, null, {status: 'timeout', model: null,
            configHash: null, elapsedMs: performance.now() - started});
        }
      };
      if (row === null) return finish(await search({ request, vector: null }));
      this.knowledge.requireEmbeddingConfig(row.id, row.revision);
      let blob: Buffer;
      try {
        blob = await this.getQueryVector(request.query, row, active, options?.queryVectors);
        this.knowledge.requireEmbeddingConfig(row.id, row.revision); this.requireActive(active);
      } catch(error) {
        this.knowledge.requireEmbeddingConfig(row.id,row.revision);
        if (recoverDeadline(error)) {
          return finish(await search({request, vector: null, degradation: 'timeout'}, callerSignal!));
        }
        this.requireActive(active);
        const reason=transientEmbeddingFailure(error);
        if(reason===null) throw error;
        return finish(await search({request,vector:null,degradation:reason}));
      }
      this.requireActive(active);
      return finish(await search({ request, vector: { configId: row.id, configRevision: row.revision, blob: normalizeEmbeddingBlob(blob, row.dimensions) } }));
    });
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const task of this.tasks) task.controller.abort();
    await Promise.allSettled([...this.tasks].map((task) => task.promise));
  }

  private async task<T>(configId: string | null, external: AbortSignal | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const signal = external === undefined ? controller.signal : AbortSignal.any([controller.signal, external]);
    const promise = Promise.resolve().then(async () => await operation(signal));
    const task: EmbeddingTask = { configId, controller, promise };
    this.tasks.add(task);
    try { return await promise; }
    catch (error) {
      const failure = error instanceof Error ? 'code' in error && typeof error.code === 'string' ? error.code : error.message : '';
      const invalidated = failure === 'research_embedding_source_changed' || failure === 'research_embedding_config_changed';
      if (!invalidated && signal.aborted && isScientificQueryTimeout(signal.reason)) {
        if (error === signal.reason || isScientificQueryTimeout(error) || error instanceof Error &&
          (error.name === 'AbortError' || failure === 'research_embedding_cancelled' && error.cause === signal.reason)) {
          throw signal.reason;
        }
        throw error;
      }
      const code = invalidated ? failure : signal.aborted || this.closed ? 'research_embedding_cancelled' : failure;
      const messages: Record<string, string> = {
        research_embedding_cancelled: '嵌入任务已取消。', research_embedding_source_changed: '来源已变化，请重新索引。',
        research_embedding_config_changed: '嵌入配置已变化，请重试。'
      };
      if (messages[code] !== undefined) throw new RocDomainError({ code, message: messages[code], category: 'conflict', retryable: false });
      throw error;
    } finally { this.tasks.delete(task); }
  }

  private select(id: string | null): EmbeddingConfigRow | null {
    const rows = this.knowledge.listEmbeddingConfigRows();
    const row = id === null ? rows.find((entry) => entry.enabled === 1) : rows.find((entry) => entry.id === id);
    if (row === undefined) {
      if (id !== null) throw new Error('research_embedding_config_not_found');
      return null;
    }
    return this.knowledge.requireEmbeddingConfig(row.id, row.revision);
  }

  private async apiKey(row: EmbeddingConfigRow): Promise<string> {
    let key: string | null;
    try { key = await this.context.secrets.get(row.api_key_secret_key); }
    catch {
      throw new RocDomainError({code: 'research_embedding_key_unavailable',
        message: '无法读取嵌入模型密钥，请在「设置 → 向量与 RAG」重新录入密钥并保存。',
        category: 'validation', retryable: false,
        userAction: '重新录入嵌入模型 API Key 并保存后重试。'});
    }
    if (key === null) throw new Error('research_embedding_key_missing');
    return key;
  }

  /** Configuration recovery must remain available when an old ciphertext cannot be read. */
  private async readRecoverableKey(row: EmbeddingConfigRow): Promise<string | null> {
    try { return await this.context.secrets.get(row.api_key_secret_key); }
    catch {
      this.context.logger.warn('Research embedding credential is unavailable; re-enter it in settings.', {configId: row.id});
      return null;
    }
  }

  private async config(row: EmbeddingConfigRow, keyConfigured?: boolean): Promise<ResearchEmbeddingConfig> {
    return { id: row.id, name: row.name, baseUrl: row.base_url, model: row.model, dimensions: row.dimensions,
      keyConfigured: keyConfigured ?? ((await this.readRecoverableKey(row)) !== null), enabled: row.enabled === 1, updatedAt: row.updated_at };
  }

  /**
   * 自动探测维度的失败要能被用户读懂。
   *
   * `probeDimensions` 抛出的是协议层的错误码（`embedding_provider_http_401` 之类），直接透给
   * 界面等于让用户去看一串词；而这一行唯一需要告诉他的是「要么改地址/密钥，要么手填维度」。
   * 所以转成 `RocDomainError` 并给出可执行的下一步，原始错误码仍留在消息里。
   */
  private async probeDimensions(request: ResearchEmbeddingConfigSaveRequest): Promise<number> {
    try {
      return await this.client.probeDimensions({
        baseUrl: request.baseUrl,
        model: request.model,
        apiKey: request.apiKey
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const unauthorized = code.endsWith('_401') || code.endsWith('_403');
      throw new RocDomainError({
        code: unauthorized ? 'research_embedding_dimensions_unauthorized' : 'research_embedding_dimensions_probe_failed',
        message: unauthorized
          ? '无法自动探测维度：嵌入端点的凭据被拒绝。'
          : `无法自动探测维度：${code.length > 0 ? code : '端点未返回可用向量'}。`,
        category: unauthorized ? 'validation' : 'external',
        retryable: !unauthorized,
        userAction: '修正接入地址与 API Key，或在「维度」里手动填入该模型的实际向量维度。'
      });
    }
  }

  private requireOpen(): void { if (this.closed) throw new Error('research_embeddings_closed'); }
  private requireActive(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.closed) throw new Error('research_embedding_cancelled');
  }
}

function transientEmbeddingFailure(error: unknown): 'timeout'|'network'|'rate_limit'|'provider_unavailable'|null {
  if (!(error instanceof Error)) return null;
  if(error.name==='TimeoutError' || error.message==='embedding_provider_timeout') return 'timeout';
  if(error instanceof TypeError && /fetch failed|network|failed to fetch/i.test(error.message)) return 'network';
  if(error.message==='embedding_provider_http_429') return 'rate_limit';
  if(/^embedding_provider_http_5\d\d$/u.test(error.message)) return 'provider_unavailable';
  return null;
}

function waitForDerivedBatch<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, {once: true});
    void result.then(value => {cleanup(); resolve(value);}, error => {cleanup(); reject(error);});
  });
}

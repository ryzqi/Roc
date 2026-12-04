import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {z} from 'zod';
import {applyAgentDatabaseSchema} from '../../src/main/infrastructure/database-schemas';
import {ResearchRepository} from '../../src/main/plugins/research/repository';
import {ResearchTaskRepository} from '../../src/main/plugins/research/research-task-repository';
import {ResearchEmbeddingService} from '../../src/main/plugins/research/embedding-service';
import {OpenAICompatibleEmbeddingClient} from '../../src/main/plugins/research/embedding-client';
import {loadResearchVectorExtension} from '../../src/main/plugins/research/research-vector-extension';
import {ScholarlyRelationsRepository} from '../../src/main/plugins/research/scholarly-relations-repository';
import {ScientificRetrievalRouter} from '../../src/main/plugins/research/scientific-retrieval-router';
import {ScientificQueryOrchestrator} from '../../src/main/plugins/research/scientific-query-orchestrator';
import {scientificQueryRequestSchema} from '../../src/shared/schemas/research-scientific-query';
import {scientificContextRequestSchema} from '../../src/shared/schemas/research-scientific-context';
import {scientificEvidenceRequestSchema} from '../../src/shared/schemas/research-scientific-evidence';

export type ControlledScientificEmbedding = {
  configId: 'controlled-public-pipeline'; revision: 1; model: 'sha256-vector4/1'; dimensions: 4;
};
export type ScientificResearchTransportReceipt = {
  sequence: number; requestJson: string; requestHash: string; responseJson: string;
  responseHash: string; status: 200; elapsedMs: number;
};
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

// This boundary accepts production source/configuration only, never a Task,
// expected answer, reviewer, evaluator or inference provider credential.
export async function openProductionScientificResearch(input: {
  databasePath: string; agentDatabasePath: string; libraryRoot: string; projectId: string;
  documentIds: readonly string[]; embedding: ControlledScientificEmbedding; signal: AbortSignal;
}) {
  input.signal.throwIfAborted();
  const researchDb = new Database(input.databasePath, {readonly: true, fileMustExist: true});
  const agentDb = new Database(input.agentDatabasePath);
  let embeddings: ResearchEmbeddingService | undefined;
  const transportReceipts: ScientificResearchTransportReceipt[] = [];
  try {
    loadResearchVectorExtension(researchDb);
    applyAgentDatabaseSchema(agentDb);
    const repository = new ResearchRepository(researchDb, new ResearchTaskRepository(agentDb));
    const project = repository.getProject(input.projectId);
    if (project.status === 'archived' || !input.documentIds.length
      || new Set(input.documentIds).size !== input.documentIds.length) throw new Error('scientific_research_project_invalid');
    const enabled = repository.knowledge.listEmbeddingConfigRows().filter(row => row.enabled === 1);
    if (enabled.length !== 1 || enabled[0]!.id !== input.embedding.configId
      || enabled[0]!.revision !== input.embedding.revision || enabled[0]!.model !== input.embedding.model
      || enabled[0]!.dimensions !== input.embedding.dimensions
      || enabled[0]!.base_url !== 'https://embedding.fixture.invalid/v1') {
      throw new Error('scientific_research_embedding_configuration_changed');
    }
    const secretKey = enabled[0]!.api_key_secret_key;
    const logger = {info() {}, warn() {}, error() {}, event() {}};
    embeddings = new ResearchEmbeddingService(repository.knowledge,
      new OpenAICompatibleEmbeddingClient(async (url, init) => {
        if (url !== 'https://embedding.fixture.invalid/v1/embeddings') throw new Error('scientific_research_transport_route_denied');
        input.signal.throwIfAborted(); init.signal?.throwIfAborted();
        const requestJson = String(init.body);
        const request = z.object({model: z.literal('sha256-vector4/1'), input: z.array(z.string()),
          encoding_format: z.literal('float')}).strict().parse(JSON.parse(requestJson));
        const started = performance.now();
        // The exact same offline transport as the source pipeline. These
        // vectors exercise production retrieval, never scientific quality.
        const responseJson = JSON.stringify({data: request.input.map((text, index) => {
          const bytes = createHash('sha256').update(text).digest();
          return {index, embedding: [1, 1 + bytes[0]! / 255, 1 + bytes[1]! / 255, 1 + bytes[2]! / 255]};
        })});
        transportReceipts.push({sequence: transportReceipts.length + 1, requestJson, requestHash: digest(requestJson),
          responseJson, responseHash: digest(responseJson), status: 200, elapsedMs: Math.max(0, performance.now() - started)});
        return new Response(responseJson, {status: 200, headers: {'content-type': 'application/json'}});
      }), {logger, secrets: {get: async key => {
        if (key !== secretKey) throw new Error('scientific_research_transport_credential_denied');
        return 'offline-evaluation-only';
      }, set: async () => {throw new Error('scientific_research_transport_credential_write_denied');},
      clear: async () => {throw new Error('scientific_research_transport_credential_write_denied');}}});
    const router = new ScientificRetrievalRouter(repository, embeddings,
      {library: input.libraryRoot, index: null}, new ScholarlyRelationsRepository(researchDb, repository));
    const query = new ScientificQueryOrchestrator(router, embeddings);
    const scope = (projectId: string | null, documentIds: readonly string[]) => {
      if (projectId !== input.projectId || !documentIds.length
        || documentIds.some(id => !input.documentIds.includes(id))) throw new Error('scientific_research_scope_denied');
    };
    return {
      get transportReceipts() {return structuredClone(transportReceipts);},
      query: async (value: unknown, signal: AbortSignal) => {
        const request = scientificQueryRequestSchema.parse(value);
        scope(request.projectId, request.documentIds);
        if (request.rerank !== 'none' || request.embeddingConfigId !== null
          && request.embeddingConfigId !== input.embedding.configId) throw new Error('scientific_research_configuration_denied');
        const result = await query.search(request, signal);
        for (const round of result.rounds) scope(round.plan.scope.projectId, round.plan.scope.documentIds);
        return result;
      },
      context: async (value: unknown, signal: AbortSignal) => {
        const request = scientificContextRequestSchema.parse(value);
        scope(request.search.plan.scope.projectId, request.search.plan.scope.documentIds);
        return await router.readContext(request, signal);
      },
      validate: async (value: unknown, signal: AbortSignal) => {
        const request = scientificEvidenceRequestSchema.parse(value);
        scope(request.search.plan.scope.projectId, request.search.plan.scope.documentIds);
        if (request.context.projectId !== input.projectId) throw new Error('scientific_research_context_project_denied');
        return await router.validateEvidence(request, signal);
      },
      close: async () => {await embeddings!.shutdown(); agentDb.close(); researchDb.close();}
    };
  } catch (error) {
    await embeddings?.shutdown(); agentDb.close(); researchDb.close();
    throw error;
  }
}

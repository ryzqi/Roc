import {createHash} from 'node:crypto';
import type {Database} from 'better-sqlite3';
import {z} from 'zod';
import type {LangChainModelFactory} from '../../src/main/services/langchain-model-factory';
import type {ResearchRepository} from '../../src/main/plugins/research/repository';
import type {ProcessingStageEvent} from '../../src/main/plugins/research/processing-trace';
import {createWikiSynthesizer} from '../../src/main/plugins/research/wiki-synthesis';
import {wikiResynthesizeSchema} from '../../src/shared/schemas/research-wiki-pages';

type WikiFactory = Pick<LangChainModelFactory, 'createDefaultChatModel'> &
  Partial<Pick<LangChainModelFactory, 'defaultChatModelStamp'>>;
type RecordedCall = {
  sequence: number; name: 'wiki_scientific_synthesis' | 'wiki_scientific_explanation' | 'wiki_scientific_support';
  schemaJson: string; schemaHash: string; requestJson: string; requestHash: string;
  responseJson: string | null; responseHash: string | null; errorCode: string | null; elapsedMs: number;
};
type CapturableRunnable = {invoke(input: unknown, options: unknown): Promise<unknown>};
export type GeneratedWikiCaptureRequest = {
  db: Database;
  repository: Pick<ResearchRepository, 'wiki' | 'processing'>;
  factory: WikiFactory;
  caseId: string; fixtureId: string; projectId: string; pageId: string; sectionIds: string[];
  signal?: AbortSignal;
};
export type GeneratedWikiObservation = {
  schemaVersion: 1; kind: 'controlled-production-generated-wiki';
  caseId: string; fixtureId: string; projectId: string; pageId: string; sectionIds: string[];
  beforeRevision: number; afterRevision: number; beforeSnapshotHash: string; afterSnapshotHash: string;
  historicalRevisions: Array<{revision: number; sha256: string}>;
  status: 'published' | 'failed'; failureCode: string | null;
  modelStampBefore: string | null; modelStampAfter: string | null;
  modelCalls: RecordedCall[]; processingEventsJson: string[]; elapsedMs: number; providerUsage: null;
};

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const callNameSchema = z.enum(['wiki_scientific_synthesis', 'wiki_scientific_explanation', 'wiki_scientific_support']);
const captureIdentitySchema = z.object({caseId: z.string().min(1).max(2048), fixtureId: z.string().min(1).max(2048)}).strict();
const serialize = (value: unknown): string => {
  const result = JSON.stringify(value);
  if (result === undefined || Buffer.byteLength(result) > 32 * 1024 * 1024) throw new Error('generated_wiki_capture_size_invalid');
  return result;
};
const failureCode = (error: unknown): string => error instanceof Error && error.name === 'AbortError'
  ? 'generated_wiki_cancelled'
  : error instanceof Error && /^(?:wiki_|research_|generated_wiki_)[a-z0-9_]{1,180}$/u.test(error.message)
    ? error.message : 'generated_wiki_generation_failed';

/** Observe the production Runnable without changing prompts, schemas, model
 * options, deadlines or output. This records parsed structured responses;
 * provider wire/usage evidence must come from the eventual host model broker. */
function recordedFactory(factory: WikiFactory, calls: RecordedCall[]): WikiFactory {
  return {
    ...(factory.defaultChatModelStamp ? {defaultChatModelStamp: () => factory.defaultChatModelStamp!()} : {}),
    createDefaultChatModel: async options => {
      const handle = await factory.createDefaultChatModel(options);
      const model = new Proxy(handle.model, {
        get(target, property, receiver): unknown {
          if (property !== 'withStructuredOutput') return Reflect.get(target, property, receiver) as unknown;
          return (schema: unknown, structuredOptions: unknown): CapturableRunnable => {
            const parsedOptions = z.object({name: callNameSchema}).passthrough().parse(structuredOptions);
            if (!(schema instanceof z.ZodType)) throw new Error('generated_wiki_capture_schema_invalid');
            const schemaJson = serialize(z.toJSONSchema(schema));
            const runnable = Reflect.apply(target.withStructuredOutput, target, [schema, structuredOptions]) as CapturableRunnable;
            return new Proxy(runnable, {
              get(structured, key, nestedReceiver): unknown {
                if (key !== 'invoke') return Reflect.get(structured, key, nestedReceiver) as unknown;
                return async (messages: unknown, invokeOptions: unknown): Promise<unknown> => {
                  const requestJson = serialize(messages);
                  const call: RecordedCall = {sequence: calls.length + 1, name: parsedOptions.name,
                    schemaJson, schemaHash: sha256(schemaJson), requestJson, requestHash: sha256(requestJson),
                    responseJson: null, responseHash: null, errorCode: null, elapsedMs: 0};
                  calls.push(call);
                  const started = performance.now();
                  try {
                    const result = await structured.invoke(messages, invokeOptions);
                    call.responseJson = serialize(result); call.responseHash = sha256(call.responseJson);
                    return result;
                  } catch (error) {
                    call.errorCode = failureCode(error); throw error;
                  } finally {call.elapsedMs = Math.max(0, performance.now() - started);}
                };
              }
            });
          };
        }
      });
      return {...handle, model};
    }
  };
}

/** The caller owns a disposable repository, current scientific source provider
 * and a controlled model factory. No hidden reference facts, reviewer labels or
 * expected output enter this function. It neither creates extraction proposals
 * nor claims original-PDF quality or source-update/recovery measurement. */
export async function captureGeneratedScientificWiki(input: GeneratedWikiCaptureRequest): Promise<GeneratedWikiObservation> {
  const {caseId, fixtureId} = captureIdentitySchema.parse({caseId: input.caseId, fixtureId: input.fixtureId});
  const {db, repository} = input;
  const before = await repository.wiki.readCurrent(input.projectId, input.pageId, input.signal);
  const request = wikiResynthesizeSchema.parse({projectId: input.projectId, pageId: input.pageId,
    sectionIds: input.sectionIds, expectedRevision: before.page.revision, expectedBasisDigest: before.basisDigest});
  const rawRevision = (number: number): string => {
    const row = db.prepare('SELECT snapshot_json FROM research_wiki_revisions WHERE page_id=? AND revision=?')
      .get(input.pageId, number) as {snapshot_json: string} | undefined;
    if (!row) throw new Error('generated_wiki_capture_revision_missing');
    return row.snapshot_json;
  };
  const beforeSnapshotHash = sha256(rawRevision(before.page.revision));
  const historicalRevisions = (db.prepare('SELECT revision,snapshot_json FROM research_wiki_revisions WHERE page_id=? ORDER BY revision')
    .all(input.pageId) as Array<{revision: number; snapshot_json: string}>)
    .map(row => ({revision: row.revision, sha256: sha256(row.snapshot_json)}));
  const modelStamp = (): string | null => input.factory.defaultChatModelStamp
    ? sha256(input.factory.defaultChatModelStamp()) : null;
  const modelStampBefore = modelStamp(), modelCalls: RecordedCall[] = [], processingEventsJson: string[] = [];
  repository.wiki.configureSynthesis(createWikiSynthesizer(recordedFactory(input.factory, modelCalls)));
  const previousEmit = repository.processing.emit;
  repository.processing.emit = (event: ProcessingStageEvent): void => {
    if (processingEventsJson.length >= 100) throw new Error('generated_wiki_capture_event_limit');
    processingEventsJson.push(serialize(event));
    previousEmit.call(repository.processing, event);
  };
  let status: GeneratedWikiObservation['status'] = 'published', error: string | null = null;
  const started = performance.now();
  try {await repository.wiki.resynthesize(request, input.signal);}
  catch (cause) {status = 'failed'; error = failureCode(cause);}
  finally {repository.processing.emit = previousEmit;}
  const row = db.prepare('SELECT revision FROM research_wiki_pages WHERE id=? AND project_id=?')
    .get(input.pageId, input.projectId) as {revision: number} | undefined;
  if (!row) throw new Error('generated_wiki_capture_page_missing');
  return {schemaVersion: 1, kind: 'controlled-production-generated-wiki',
    caseId, fixtureId, projectId: input.projectId, pageId: input.pageId, sectionIds: request.sectionIds,
    beforeRevision: before.page.revision, afterRevision: row.revision,
    beforeSnapshotHash, afterSnapshotHash: sha256(rawRevision(row.revision)), historicalRevisions,
    status, failureCode: error, modelStampBefore, modelStampAfter: modelStamp(),
    modelCalls, processingEventsJson, elapsedMs: Math.max(0, performance.now() - started), providerUsage: null};
}

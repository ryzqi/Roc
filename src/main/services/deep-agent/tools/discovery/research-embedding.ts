import {createHash} from 'node:crypto';
import {z} from 'zod';
import {createCapabilityDescriptor} from '../../../../kernel/capability-descriptor';
import {getCapabilityAbortSignal} from '../../../../kernel/capability-cancellation';
import type {RocCapabilityRegistry, RocPluginContext} from '../../../../kernel/types';
import type {ResearchEmbeddingService} from '../../../../plugins/research/embedding-service';
import {abortable, checkAbort} from './text';
import type {DenseEmbeddingAdapter} from './types';

const namespace = 'roc-tool-discovery-embedding-v1';
const versionSchema = z.string().regex(/^roc-tool-discovery-embedding-v1:[a-f0-9]{64}$/u);
const dimensionsSchema = z.number().int().min(1).max(65_536);
const unavailableSchema = z.object({
  status: z.literal('unavailable'),
  reason: z.enum(['not_configured', 'configuration_changed', 'invalid_response', 'provider_error'])
}).strict();
const availableIdentitySchema = z.object({
  status: z.literal('available'), version: versionSchema, dimensions: dimensionsSchema
}).strict();
const identitySchema = z.discriminatedUnion('status', [availableIdentitySchema, unavailableSchema]);
const embeddingSchema = z.discriminatedUnion('status', [
  availableIdentitySchema.extend({vectors: z.array(z.array(z.number()).min(1).max(65_536)).max(32)}),
  unavailableSchema
]);

/** Host capabilities only: deliberately absent from renderer IPC and model tool registrations. */
export const researchToolEmbeddingCapabilities = {
  identity: createCapabilityDescriptor('research.tools.embedding.identity', z.object({}).strict(), identitySchema),
  embed: createCapabilityDescriptor('research.tools.embedding.embed', z.object({
    expectedVersion: versionSchema,
    texts: z.array(z.string().min(1)).min(1).max(32),
    purpose: z.enum(['query', 'document'])
  }).strict(), embeddingSchema)
};

type Embeddings = Pick<ResearchEmbeddingService, 'selectedIdentity' | 'embedTexts'>;
type Identity = NonNullable<ReturnType<Embeddings['selectedIdentity']>>;
type Unavailable = z.infer<typeof unavailableSchema>;
const unavailable = (reason: Unavailable['reason']): Unavailable => ({status: 'unavailable', reason});

// Hash only the service's cache identity. Neither endpoint nor credentials cross this boundary.
function version(identity: Identity): string {
  return `${namespace}:${createHash('sha256').update(JSON.stringify([
    identity.configId, identity.revision, identity.model, identity.dimensions
  ])).digest('hex')}`;
}

function validVectors(vectors: readonly (readonly number[])[], count: number, dimensions: number): boolean {
  return vectors.length === count && vectors.every(vector => vector.length === dimensions &&
    vector.every(Number.isFinite) && vector.some(value => value !== 0));
}

export function registerResearchToolEmbeddingCapabilities(
  context: Pick<RocPluginContext, 'pluginId' | 'capabilities'>, embeddings: Embeddings
): void {
  context.capabilities.register(context.pluginId, researchToolEmbeddingCapabilities.identity, async () => {
    checkAbort(getCapabilityAbortSignal());
    try {
      const identity = embeddings.selectedIdentity(null);
      return identity === null ? unavailable('not_configured') : availableIdentitySchema.parse({
        status: 'available', version: version(identity), dimensions: identity.dimensions
      });
    } catch { return unavailable('provider_error'); }
  });
  context.capabilities.register(context.pluginId, researchToolEmbeddingCapabilities.embed, async input => {
    const signal = getCapabilityAbortSignal();
    checkAbort(signal);
    try {
      const identity = embeddings.selectedIdentity(null);
      if (identity === null) return unavailable('not_configured');
      if (version(identity) !== input.expectedVersion) return unavailable('configuration_changed');
      const result = await embeddings.embedTexts(input.texts, `${namespace}:${input.purpose}`, signal);
      checkAbort(signal);
      const current = embeddings.selectedIdentity(null);
      if (current === null || version(current) !== input.expectedVersion ||
        result.configId !== identity.configId || result.revision !== identity.revision) {
        return unavailable('configuration_changed');
      }
      const parsed = embeddingSchema.safeParse({status: 'available', version: input.expectedVersion,
        dimensions: identity.dimensions, vectors: result.vectors});
      if (!parsed.success || !validVectors(result.vectors, input.texts.length, identity.dimensions)) {
        return unavailable('invalid_response');
      }
      return parsed.data;
    } catch (error) {
      checkAbort(signal);
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      return unavailable(code === 'research_embedding_config_changed' ? 'configuration_changed' : 'provider_error');
    }
  });
}

export type ResearchToolEmbeddingAdapterResult =
  | {readonly status: 'available'; readonly adapter: DenseEmbeddingAdapter}
  | Unavailable;

/** Snapshot the already enabled Research configuration; never enable or choose a provider here. */
export async function createResearchToolEmbeddingAdapter(
  capabilities: Pick<RocCapabilityRegistry, 'invoke'>, signal?: AbortSignal
): Promise<ResearchToolEmbeddingAdapterResult> {
  checkAbort(signal);
  let identity: z.infer<typeof identitySchema>;
  try {
    const response = await abortable(capabilities.invoke(researchToolEmbeddingCapabilities.identity.name, {}, signal), signal);
    checkAbort(signal);
    const parsed = identitySchema.safeParse(response);
    if (!parsed.success) return unavailable('invalid_response');
    identity = parsed.data;
  } catch (error) {
    checkAbort(signal);
    return unavailable(error instanceof Error && ['capability_not_found', 'capability_not_ready'].includes(error.message)
      ? 'not_configured' : 'provider_error');
  }
  if (identity.status === 'unavailable') return identity;
  const {version: selectedVersion, dimensions} = identity;
  const adapter: DenseEmbeddingAdapter = Object.freeze({
    version: selectedVersion, dimensions,
    async embed({texts, purpose, signal: requestSignal}) {
      checkAbort(requestSignal);
      let response: unknown;
      try {
        response = await abortable(capabilities.invoke(researchToolEmbeddingCapabilities.embed.name,
          {expectedVersion: selectedVersion, texts: [...texts], purpose}, requestSignal), requestSignal);
      } catch {
        checkAbort(requestSignal);
        throw new Error('research_tool_embedding_provider_error');
      }
      checkAbort(requestSignal);
      const parsed = embeddingSchema.safeParse(response);
      if (!parsed.success) throw new Error('research_tool_embedding_invalid_response');
      const result = parsed.data;
      if (result.status === 'unavailable') throw new Error(`research_tool_embedding_${result.reason}`);
      if (result.version !== selectedVersion || result.dimensions !== dimensions ||
        !validVectors(result.vectors, texts.length, dimensions)) throw new Error('research_tool_embedding_invalid_response');
      return {version: selectedVersion, vectors: result.vectors};
    }
  });
  return {status: 'available', adapter};
}

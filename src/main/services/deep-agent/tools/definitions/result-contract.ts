import {z} from 'zod';
import type {ToolDiscoveryMetadata} from '../catalog/types';

/** A result decoder is executable local code, never a promise made by remote metadata. */
export type ToolResultContract = {
  readonly version: 'roc-tool-result-v1';
  readonly outputSchema: Record<string, unknown>;
  readonly decodeHandles: (content: unknown) => readonly string[];
};

type RuntimeTool = {metadata?: Record<string, unknown>};
type Discovery = Partial<Omit<ToolDiscoveryMetadata, 'discoverySource'>>;
const runtimeContracts = new WeakMap<object, ToolResultContract>();
const metadataContracts = new WeakMap<object, ToolResultContract>();

/**
 * Keep the output schema, runtime parser and trusted handle decoder together.
 * Factories call parse before returning a result, then bind the actual tool.
 * Metadata publishes only JSON; executable contracts remain process-local.
 */
export function defineToolResult<S extends z.ZodType>(schema: S, options: {
  discovery?: Discovery;
  handles?: (result: z.output<S>) => readonly string[];
} = {}) {
  const outputSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  const contract: ToolResultContract = Object.freeze({
    version: 'roc-tool-result-v1',
    outputSchema,
    decodeHandles(content: unknown): readonly string[] {
      const value = parseContent(content);
      if (value === undefined) return [];
      const parsed = schema.safeParse(value);
      if (!parsed.success) return [];
      return Object.freeze([...new Set(options.handles?.(parsed.data) ?? [])]);
    }
  });
  return Object.freeze({
    contract,
    parse: (value: unknown): z.output<S> => schema.parse(value),
    bind<T extends RuntimeTool>(runtime: T): T {
      const existing = runtime.metadata ?? {};
      runtime.metadata = {...existing, modelMetadataSource: 'roc', outputSchema,
        ...(options.discovery === undefined ? {} : {
          toolCatalog: {...record(existing.toolCatalog), ...options.discovery}
        })};
      runtimeContracts.set(runtime, contract);
      // Framework wrappers may retain the original metadata object while
      // replacing the tool object. A copied or remotely supplied object is not trusted.
      metadataContracts.set(runtime.metadata, contract);
      return runtime;
    }
  });
}

export function readToolResultContract(runtime: unknown): ToolResultContract | undefined {
  if (runtime === null || typeof runtime !== 'object') return undefined;
  const direct = runtimeContracts.get(runtime);
  if (direct !== undefined) return direct;
  const metadata = Reflect.get(runtime, 'metadata');
  return metadata !== null && typeof metadata === 'object' ? metadataContracts.get(metadata) : undefined;
}

/** Use only after the host has checked the real ToolMessage status and call identity. */
export function observeToolResult(contract: ToolResultContract | undefined, content: unknown): readonly string[] {
  return contract?.decodeHandles(content) ?? [];
}

function parseContent(content: unknown): unknown {
  if (typeof content !== 'string') return undefined;
  try {return JSON.parse(content);} catch {return undefined;}
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

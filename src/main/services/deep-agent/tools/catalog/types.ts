import type { RunCapabilityManifestToolV1 } from '../../../../../shared/types';

export type Immutable<T> = T extends readonly (infer U)[] ? readonly Immutable<U>[]
  : T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;

export type CatalogJson = null | boolean | number | string | readonly CatalogJson[]
  | { readonly [key: string]: CatalogJson };
export type CatalogSchema = boolean | { readonly [key: string]: CatalogJson };

/** Structural input: real framework tools can be passed without wrapping their callable. */
export type RuntimeCatalogTool = {
  readonly name: string;
  readonly description: string;
  readonly schema: unknown;
  readonly metadata?: unknown;
};

export type ToolSchemaContract = {
  readonly normalizedSchemaVersion: 1;
  readonly schema: CatalogSchema;
  readonly hash: string;
  readonly version: string;
};

/** A declaration records available metadata; it does not claim output validation occurred. */
export type ToolOutputContract =
  | (ToolSchemaContract & { readonly status: 'declared'; readonly source: 'runtime.metadata.outputSchema' })
  | { readonly status: 'unknown'; readonly source: 'unknown'; readonly schema: null;
      readonly hash: null; readonly version: null };

export type ToolExemplar = {
  readonly source: string;
  readonly input: CatalogJson;
};

/** Discovery only. Handles may be conditional or already held from an earlier call. */
export type ToolDiscoveryMetadata = {
  readonly domain: string;
  readonly taskTags: readonly string[];
  readonly aliases: readonly string[];
  /** Canonical tool IDs. These describe available prerequisite providers, not grants or calls to execute. */
  readonly prerequisites: readonly string[];
  readonly consumes: readonly string[];
  readonly produces: readonly string[];
  readonly exemplars: readonly ToolExemplar[];
  readonly discoverySource: string;
};

export type ToolDescriptor = Immutable<RunCapabilityManifestToolV1> & ToolDiscoveryMetadata & {
  readonly id: string;
  /** Actual supplied runtime name; MCP tools may still have their prefixed transport name. */
  readonly name: string;
  readonly description: string;
  readonly normalizedSchemaVersion: 1;
  readonly inputSchema: CatalogSchema;
  readonly schemaHash: string;
  readonly schemaVersion: string;
  readonly outputContract: ToolOutputContract;
  readonly descriptorVersion: string;
};

export type ToolCard = Omit<ToolDescriptor, 'inputSchema' | 'outputContract'> & {
  readonly outputContractStatus: ToolOutputContract['status'];
  readonly outputSchemaHash: string | null;
  readonly outputSchemaVersion: string | null;
};

export type ToolDependencyNode = {
  readonly id: string;
  readonly prerequisites: readonly string[];
  readonly consumes: readonly string[];
  readonly produces: readonly string[];
};

export type ToolCatalog = {
  readonly formatVersion: 1;
  readonly normalizedSchemaVersion: 1;
  readonly catalogVersion: string;
  readonly descriptors: readonly ToolDescriptor[];
  readonly cards: readonly ToolCard[];
  readonly dependencyGraph: readonly ToolDependencyNode[];
};

export type ToolCatalogSnapshot = {
  readonly formatVersion: 1;
  readonly normalizedSchemaVersion: 1;
  readonly catalogVersion: string;
  readonly descriptors: readonly {
    readonly id: string;
    readonly name: string;
    readonly modelVisibleName: string;
    readonly descriptorVersion: string;
    readonly inputSchemaHash: string;
    readonly inputSchemaVersion: string;
    readonly outputContractStatus: ToolOutputContract['status'];
    readonly outputSchemaHash: string | null;
    readonly outputSchemaVersion: string | null;
  }[];
};

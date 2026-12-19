import { z } from 'zod';

// 工具协议代次独立于数据库及快照结构版本；缺失标识只允许历史读取。
export const TOOL_PROTOCOL_VERSION = 2;
export const toolProtocolVersionSchema = z.literal(TOOL_PROTOCOL_VERSION);
export const toolProtocolEnvelopeSchema = z.object({toolProtocolVersion: toolProtocolVersionSchema}).passthrough();

const id = z.string().min(1).max(256);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);

/** A root Task is not a DAG node; chat/owned operations bind to their stage owner. */
export const executionNodeBindingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('dag'), nodeId: id, graphRevision: z.number().int().positive() }).strict()
]);

export const executionInputVersionSchema = z.object({
  kind: z.enum(['skill', 'source', 'artifact', 'plan', 'context']),
  id,
  hash
}).strict();

/** Hashes describe the bytes captured at dispatch, never a later lookup of "current". */
export const frozenExecutionInputsSchema = z.object({
  schemaVersion: z.literal(1),
  requestHash: hash,
  manifestHash: hash,
  policyHash: hash,
  versions: z.array(executionInputVersionSchema).max(2048)
}).strict();

export const executionOriginSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conversation'), runId: id, grantId: id, requestHash: hash }).strict(),
  z.object({ kind: z.literal('main'), action: z.enum(['start', 'retry', 'review', 'owned']), requestId: id }).strict(),
  z.object({ kind: z.literal('human'), requestId: id, actor: z.object({kind: z.literal('user'), id}).strict() }).strict(),
  z.object({ kind: z.literal('historical'), auditId: id, reason: id }).strict()
]);

export type FrozenExecutionInputs = z.infer<typeof frozenExecutionInputsSchema>;

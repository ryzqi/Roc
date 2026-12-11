import type {RocPluginContext} from '../../kernel/types';
import { createCapabilityDescriptor as descriptor } from '../../kernel/capability-descriptor';
import {getCapabilityAbortSignal} from '../../kernel/capability-cancellation';
import {prepareWritingContextRequestSchema, writingContextRequestSchema, writingContextResultSchema,
  writingGroundingResultSchema, writingImpactResultSchema} from '../../../shared/schemas/research-writing-context';
import type {WritingContextService} from './writing-context-service';

const capabilities = {
  // Internal worker replay uses the existing grant. Model-facing tools keep the ordinary preparation schema.
  prepare: descriptor('research.writing.prepareContext', prepareWritingContextRequestSchema.extend({
    replayContextId: writingContextRequestSchema.shape.contextId.optional()
  }), writingContextResultSchema),
  check: descriptor('research.writing.checkGrounding', writingContextRequestSchema, writingGroundingResultSchema),
  impact: descriptor('research.writing.reviewImpact', writingContextRequestSchema, writingImpactResultSchema)
};
export const researchWritingContextCapabilities = Object.values(capabilities);
export function registerResearchWritingContextCapabilities(context: RocPluginContext, service: WritingContextService): void {
  context.capabilities.register(context.pluginId, capabilities.prepare, ({replayContextId, ...input}) => replayContextId === undefined
    ? service.prepare(input, getCapabilityAbortSignal()) : service.replayPrepared(input, replayContextId, getCapabilityAbortSignal()));
  context.capabilities.register(context.pluginId, capabilities.check, input => service.checkGrounding(input, getCapabilityAbortSignal()));
  context.capabilities.register(context.pluginId, capabilities.impact, input => service.reviewImpact(input, getCapabilityAbortSignal()));
}

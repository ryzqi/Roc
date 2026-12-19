import {researchDiagramHostRequestSchema, researchDiagramRequestSchema, researchDiagramResultSchema} from '../../../shared/schemas/research-diagrams';
import {RocDomainError} from '../../services/errors';
import {requireResearchHuman} from '../../services/research-human-context';
import type {RocPluginContext} from '../../kernel/types';
import type {ResearchDiagramService} from './diagram-service';
export const researchDiagramCapability = {name: 'research.diagrams.render', version: '1.0.0',
  inputSchema: researchDiagramRequestSchema, outputSchema: researchDiagramResultSchema};
export const researchDiagramHostCapability = {name: 'research.diagrams.renderFromHost', version: '1.0.0',
  inputSchema: researchDiagramHostRequestSchema, outputSchema: researchDiagramResultSchema};
export function registerResearchDiagramCapability(context: RocPluginContext, service: ResearchDiagramService): void {
  context.capabilities.register(context.pluginId, researchDiagramCapability, async input => service.render(input));
  context.capabilities.register(context.pluginId, researchDiagramHostCapability, async input => {
    requireResearchHuman('research.diagrams.renderFromHost', input.projectId);
    try {return await service.render(input);} catch (error) {
      if (error instanceof Error && error.message === 'research_diagram_source_changed') {
        throw new RocDomainError({code: error.message, message: '图稿源码已变化，请重新打开文件核对后重试。',
          category: 'conflict', retryable: false, cause: error});
      }
      if (error instanceof Error && error.message === 'research_project_archived') {
        throw new RocDomainError({code: error.message, message: '项目已归档，不能生成图稿。',
          category: 'permission', retryable: false, cause: error});
      }
      throw error;
    }
  });
}

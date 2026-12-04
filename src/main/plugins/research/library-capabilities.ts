import {literatureReadIdentifiersSchema, literatureIdentifierRecordsResultSchema} from '../../../shared/schemas/literature-identifiers';
import {literatureReadReviewsSchema, literatureReviewRecordsResultSchema} from '../../../shared/schemas/literature-review';
import {
  researchLibraryArchiveRequestSchema, researchLibraryDeleteRequestSchema, researchLibraryDeleteResultSchema, researchLibraryCitationKeyRequestSchema, researchLibraryDoiImportRequestSchema,
  researchLibraryExportRequestSchema, researchLibraryExportSchema, researchLibraryFileImportRequestSchema,
  researchLibraryIdRequestSchema, researchLibraryImportResultSchema, researchLibraryItemSchema, researchLibraryLinkRequestSchema,
  researchLibraryListRequestSchema, researchLibraryListPageRequestSchema, researchLibraryPageSchema, researchLibraryRecordImportRequestSchema,
  researchLibraryRetractionRequestSchema, researchLibraryRetractionResultSchema
} from '../../../shared/schemas/research-library';
import type { CapabilityDescriptor, CapabilitySchema, RocPluginContext } from '../../kernel/types';
import { RocDomainError } from '../../services/errors';
import type { RocErrorCategory } from '../../../shared/types';
import type { ResearchLibraryRepository } from './library-repository';
import type { ResearchLibraryService } from './library-service';
import type {LibraryDeletionService} from './library-deletion-service';
import {requireResearchHuman} from '../../services/research-human-context';

const capabilities = {
  list: descriptor('research.library.list', researchLibraryListRequestSchema, researchLibraryItemSchema.array()),
  listPage: descriptor('research.library.listPage', researchLibraryListPageRequestSchema, researchLibraryPageSchema),
  get: descriptor('research.library.get', researchLibraryIdRequestSchema, researchLibraryItemSchema),
  record: descriptor('research.library.importRecord', researchLibraryRecordImportRequestSchema, researchLibraryImportResultSchema),
  doi: descriptor('research.library.importDoi', researchLibraryDoiImportRequestSchema, researchLibraryImportResultSchema),
  file: descriptor('research.library.importFile', researchLibraryFileImportRequestSchema, researchLibraryImportResultSchema),
  export: descriptor('research.library.export', researchLibraryExportRequestSchema, researchLibraryExportSchema),
  link: descriptor('research.library.linkProject', researchLibraryLinkRequestSchema, researchLibraryItemSchema),
  archive: descriptor('research.library.archive', researchLibraryArchiveRequestSchema, researchLibraryItemSchema),
  citationKey: descriptor('research.library.setCitationKey', researchLibraryCitationKeyRequestSchema, researchLibraryItemSchema),
  retractions: descriptor('research.library.checkRetractions', researchLibraryRetractionRequestSchema, researchLibraryRetractionResultSchema),
  identifiers: descriptor('research.library.getIdentifiers', literatureReadIdentifiersSchema, literatureIdentifierRecordsResultSchema),
  reviews: descriptor('research.library.getReviews', literatureReadReviewsSchema, literatureReviewRecordsResultSchema)
};
const deleteCapability = descriptor('research.library.delete', researchLibraryDeleteRequestSchema, researchLibraryDeleteResultSchema);
export const researchLibraryCapabilities = [...Object.values(capabilities), deleteCapability];

export function registerResearchLibraryDeletion(context: RocPluginContext, service: LibraryDeletionService): void {
  context.capabilities.register(context.pluginId, deleteCapability, async input => {
    requireResearchHuman('research.library.delete', input.id);
    try {return await service.delete(input.id, input.expectedRevision);}
    catch (error) {
      if (error instanceof Error && error.message === 'research_library_version_conflict') {
        throw new RocDomainError({code: error.message, ...libraryFailures[error.message], retryable: false});
      }
      throw error;
    }
  });
}

const libraryFailures: Record<string, { message: string; category: RocErrorCategory }> = {
  research_library_item_not_found: { message: '文献不存在。', category: 'not_found' },
  research_project_not_found: { message: '研究项目不存在。', category: 'not_found' },
  research_library_version_conflict: { message: '文献已被修改，请刷新后重试。', category: 'conflict' },
  research_citation_key_duplicate: { message: '选中文献的引用键重复，请修改引用键后导出。', category: 'conflict' },
  research_library_storage_invalid: { message: '文献库记录无法解析，请从备份恢复。', category: 'degraded' },
  research_library_selection_duplicate: { message: '同一文献不能重复选择。', category: 'validation' },
  research_library_item_archived: { message: '请先恢复已归档文献。', category: 'conflict' },
  research_literature_identity_ambiguous: { message: '同一文献身份对应多个文库条目，请先人工核对并整理。', category: 'conflict' },
  research_library_identifier_observation_mismatch: { message: '外部标识与原始来源记录不一致，导入已取消。', category: 'validation' },
  research_library_identifier_observation_conflict: { message: '同一检索位置已有不同的标识记录，导入已取消。', category: 'conflict' },
  research_library_review_observation_mismatch: { message: '审查信息与原始来源记录不一致，导入已取消。', category: 'validation' },
  research_library_review_observation_conflict: { message: '同一检索位置已有不同的审查信息，导入已取消。', category: 'conflict' },
  research_arxiv_identifier_invalid: { message: 'arXiv 标识符格式无效。', category: 'validation' },
  research_pmid_identifier_invalid: { message: 'PMID 格式无效。', category: 'validation' },
  research_europe_pmc_identifier_invalid: { message: 'Europe PMC 标识符缺少有效来源命名空间。', category: 'validation' },
  research_project_archived: { message: '请先恢复已归档的研究项目。', category: 'conflict' },
  research_doi_invalid: { message: 'DOI 格式无效。', category: 'validation' },
  research_doi_response_mismatch: { message: 'DOI 服务返回了其他文献，导入已取消。', category: 'external' },
  research_doi_response_too_large: { message: 'DOI 服务响应超出大小限制。', category: 'external' },
  research_doi_response_invalid: { message: 'DOI 服务响应格式无效。', category: 'external' },
  research_bibliography_parse_failed: { message: '参考文献文件包含语法错误，请修正后重新导入。', category: 'validation' },
  research_bibliography_title_required: { message: '参考文献缺少标题。', category: 'validation' },
  research_bibliography_type_unsupported: { message: '文献类型无法转换为指定格式。', category: 'validation' },
  research_bibliography_journal_conflict: { message: '文献中的期刊名称字段冲突，请修正来源后重新导入。', category: 'conflict' },
  research_csl_type_unsupported: { message: 'CSL JSON 中包含不支持的文献类型。', category: 'validation' },
  research_csl_date_invalid: { message: 'CSL JSON 中包含无效日期。', category: 'validation' },
  research_toolchain_unavailable: { message: '科研工具链不可用，请检查应用资源。', category: 'degraded' },
  research_models_unavailable: { message: '解析模型尚未下载，请先在科研工作台下载。', category: 'degraded' },
  research_toolchain_source_mismatch: { message: '科研工具链与当前应用版本不匹配。', category: 'degraded' }
};

export function registerResearchLibraryCapabilities(context: RocPluginContext, repository: ResearchLibraryRepository, service: ResearchLibraryService): void {
  function register<TInput, TOutput>(capability: CapabilityDescriptor<TInput, TOutput>, run: (input: TInput) => TOutput | Promise<TOutput>): void {
    context.capabilities.register(context.pluginId, capability, async (input) => {
      try { return await run(input); }
      catch (error) {
        const code = error instanceof Error ? error.message.split(':', 1)[0] : '';
        const failure = libraryFailures[code];
        if (failure === undefined) throw error;
        throw new RocDomainError({ code, ...failure, retryable: false });
      }
    });
  }
  register(capabilities.list, (input) => repository.list(input));
  register(capabilities.listPage, (input) => repository.listPage(input));
  register(capabilities.get, (input) => repository.get(input.id));
  register(capabilities.record, (input) => service.importRecord(input));
  register(capabilities.doi, (input) => service.importDoi(input));
  register(capabilities.file, (input) => service.importFile(input));
  register(capabilities.export, (input) => service.export(input));
  register(capabilities.link, (input) => repository.link(input.id, input.projectId, input.linked, {notify: true}));
  register(capabilities.archive, (input) => repository.archive(input.id, input.expectedRevision, input.archived));
  register(capabilities.citationKey, (input) => repository.setCitationKey(input.id, input.expectedRevision, input.citationKey));
  register(capabilities.retractions, (input) => service.checkRetractions(input));
  register(capabilities.identifiers, (input) => repository.getIdentifiers(input));
  register(capabilities.reviews, (input) => repository.getReviews(input));
}

function descriptor<TInput, TOutput>(name: string, inputSchema: CapabilitySchema<TInput>, outputSchema: CapabilitySchema<TOutput>): CapabilityDescriptor<TInput, TOutput> {
  return { name, version: '1.0.0', inputSchema, outputSchema };
}

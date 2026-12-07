import {RocDomainError} from '../../services/errors';

export const scientificQueryTimeBudgetMs = 120_000;
const timeoutCode = 'research_scientific_query_time_budget';

export function scientificQueryTimeout(): RocDomainError {
  return new RocDomainError({code: timeoutCode, category: 'degraded', retryable: true,
    message: '知识库检索超时，暂未获得可用结果。请缩小检索范围或稍后重试。',
    userAction: '选择更少的文档、简化问题，或检查嵌入与精排服务后重试。'});
}

/** Check the domain code across service/bundle boundaries, preserving the abort reason. */
export function isScientificQueryTimeout(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === timeoutCode;
}

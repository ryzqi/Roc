import {z} from 'zod';
import {researchOwnedExperimentStartSchema} from '../../../shared/schemas/research-experiments';
import {researchOwnedFigureStartSchema} from '../../../shared/schemas/research-figures';
import {researchOwnedExportPrepareSchema} from '../../../shared/schemas/research-exports';

// 环境身份由宿主准备并验证，不再让模型复制环境回执或选择历史解释器。
export const roleExperimentStartSchema = z.discriminatedUnion('engine', [
  z.strictObject(researchOwnedExperimentStartSchema.options[0].shape).omit({runtime:true, expectedEnvironmentHash:true}),
  z.strictObject(researchOwnedExperimentStartSchema.options[1].shape).omit({runtime:true, expectedEnvironmentHash:true})
]);
export type RoleExperimentStart = z.infer<typeof roleExperimentStartSchema>;
const replacement = z.string().min(1).nullable();
export const roleFigureStartSchema = z.strictObject(researchOwnedFigureStartSchema.shape)
  .omit({expectedEnvironmentHash:true}).extend({replacesFigureId:replacement});
export const roleExportPrepareSchema = researchOwnedExportPrepareSchema.extend({replacesExportId:replacement});

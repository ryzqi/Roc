import {z} from 'zod';
import {researchWorkflowSnapshotSchema} from '../../../shared/schemas/research';
import {researchReviewCycleSchema} from '../../../shared/schemas/research-runs';
import {handoffStages} from '../research/stage-handoff';

type NextAction = {
  code: string;
  actor: 'agent' | 'human';
  instruction: string;
  subjectIds: string[];
};
type Finding = {code: string; severity: 'blocked' | 'needs_review' | 'information'; message: string; subjectIds: string[]};

class InspectionFindings {
  readonly findings: Finding[] = [];
  readonly nextActions: NextAction[] = [];

  add(code: string, message: string, actor: NextAction['actor'], instruction: string,
    subjectIds: string[] = [], severity: Finding['severity'] = 'needs_review'): void {
    this.findings.push({code, severity, message, subjectIds});
    this.nextActions.push({code, actor, instruction, subjectIds});
  }

}

export function workflowGuidance(data: z.infer<typeof researchWorkflowSnapshotSchema>, cycle?: z.infer<typeof researchReviewCycleSchema> | null) {
  const findings = new InspectionFindings();
  const stage = data.stages.find(item => item.stage === data.currentStage);
  if (stage === undefined) throw new Error('research_stage_not_found');
  if (data.projectStatus === 'archived') findings.add('project_archived', '项目已归档，只能读取。', 'human',
    '项目已归档，只能读取；由用户决定是否恢复项目。', [data.projectId], 'blocked');
  else if (data.projectStatus === 'paused') findings.add('project_paused', '项目已暂停。', 'human',
    '项目已暂停，请用户确认是否继续。', [data.projectId], 'blocked');
  else if (data.projectStatus === 'active') {
    if (['blocked', 'failed'].includes(stage.status)) findings.add(`stage_${stage.status}`, stage.lastError ?? '阶段无法继续。',
      'agent', '读取当前阶段运行和工件，依据真实错误补齐材料或形成修复提案；不要直接批准。', stage.artifactIds, 'blocked');
    else if (stage.status === 'waiting_approval') findings.add('stage_waiting_approval', '当前阶段等待人工审核。', 'human',
      stage.stage === 'writing' || stage.stage === 'revision'
        ? '用 artifact_read 读取保存稿；按 writingContexts 调 research_inspect_writing 核对段落，说明缺少依据或未核对的章节，请用户在项目概览的「项目阶段与审核」面板审核并决定。'
        : '阅读当前工件和检查报告，请用户在项目概览的「项目阶段与审核」面板审核并决定。', stage.artifactIds, 'blocked');
    else if (stage.status === 'paused') findings.add('stage_paused', '当前阶段已暂停。', 'human',
      '确认恢复当前阶段后继续原任务。', stage.artifactIds, 'blocked');
    else if (stage.status === 'locked') findings.add('stage_locked', '当前阶段尚未解锁。', 'agent',
      '检查前置阶段和未完成闸门，不绕过阶段依赖。', stage.artifactIds, 'blocked');
    else if (stage.status === 'ready' && cycle === null && ['review', 'revision', 'export'].includes(stage.stage)) {
      findings.add('review_cycle_missing', '缺少当前审稿周期。', 'agent',
        '先核对获批稿件和审稿状态，不使用历史稿件代替。', [], 'blocked');
    } else if (stage.status === 'ready') {
      const stages = handoffStages(stage.stage, (cycle?.revisionRound ?? 0) > 0);
      const subjectIds = [...new Set(stages.flatMap(source => {
        if (source === 'writing' || source === 'revision') return cycle ? [cycle.manuscriptArtifactId] : [];
        if (source === 'review') return cycle?.reportArtifactIds ?? [];
        const input = data.stages.find(item => item.stage === source);
        return input?.gateApproved ? input.artifactIds : [];
      }))];
      const instruction = stages.length === 0 ? '确认研究问题后，在项目概览的「项目阶段与审核」面板启动检索方案。'
        : subjectIds.length ? '核对列出的已批准上游材料，在项目概览启动当前阶段。实际输入以运行冻结记录为准；不得把候选当作已读取。'
          : '尚未看到获批的直接上游产物；先核对前序阶段与缺口，再由用户决定是否启动，不要宣称已有交接依据。';
      findings.nextActions.push({code: 'stage_ready', actor: 'human', instruction, subjectIds});
    } else if (stage.status === 'running') findings.nextActions.push({code: 'stage_running', actor: 'agent',
      instruction: stage.activeRunId === null ? '核对最近的阶段运行回执和闸门状态，不重复启动。' : '按当前 runId 读取已有阶段运行回执，不重复启动。',
      subjectIds: stage.activeRunId === null ? [] : [stage.activeRunId]});
  }
  return findings;
}


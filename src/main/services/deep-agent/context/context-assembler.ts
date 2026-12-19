import type { ClientTool } from '@langchain/core/tools';

import type { ChatStartRunRequest, RunExecutionSnapshot, WorkflowHint } from '../../../../shared/types';
import type { ExplicitSkillContext } from './explicit-skills';
import type { ReferencedFileContext } from './referenced-files';
import type { ContextArtifactStore } from './context-artifact-store';
import { createContextArtifactReadTool } from './context-artifact-tool';
import type { MemoryRememberAdapter, MemorySearchAdapter } from './memory-tools';
import { createRememberTool } from './memory-tools';
import type { SessionSearchAdapter } from './session-search-tool';
import type { RuntimeWorkspaceIdentity } from './workspace-scope';
import { buildPromptBlocks, serializePromptBlocks } from './prompt-blocks';
import { createRecallTool } from './recall-tool';
import { resolveRuntimeWorkspaceIdentity } from './workspace-scope';

export type ContextHarness = {
  systemPrompt: string;
  tools: ClientTool[];
  memorySources: string[];
  skillSources: string[];
  workspaceIdentity: RuntimeWorkspaceIdentity | null;
};

export function assembleContextHarness(input: {
  memoryApplicability: string;
  artifactStore: ContextArtifactStore;
  enabledCapabilities: ChatStartRunRequest['enabledCapabilities'];
  workflowHint: WorkflowHint;
  workspacePath: string | null;
  memorySources: string[];
  baseTools: ClientTool[];
  allowedToolNames: readonly string[];
  searchSessions: SessionSearchAdapter;
  searchMemory: MemorySearchAdapter;
  remember: MemoryRememberAdapter;
  runId: string;
  threadId: string;
  userInput: string;
  explicitSkillContexts: readonly ExplicitSkillContext[];
  referencedFileContexts: readonly ReferencedFileContext[];
  researchProjectId: string | null;
  taskContract: RunExecutionSnapshot['taskContract'];
}): ContextHarness {
  const workspaceIdentity = resolveRuntimeWorkspaceIdentity(input.workspacePath);
  const recallTool = createRecallTool({workspacePath: input.workspacePath, applicability: input.memoryApplicability,
    searchSessions: input.searchSessions, searchMemory: input.searchMemory});
  const rememberTool = createRememberTool({
    remember: input.remember,
    applicability: input.memoryApplicability,
    runId: input.runId,
    threadId: input.threadId,
    workspacePath: input.workspacePath,
    userInput: input.userInput
  });
  const contextArtifactReadTool = createContextArtifactReadTool({
    artifactStore: input.artifactStore,
    threadId: input.threadId,
    workspaceHash: workspaceIdentity === null ? null : workspaceIdentity.hash
  });
  const allowedToolNames = new Set(input.allowedToolNames);
  const manifestAuthorizedTools = [
    ...input.baseTools.filter(tool => allowedToolNames.has(tool.name)),
    ...(allowedToolNames.has(recallTool.name) ? [recallTool] : []),
    ...(allowedToolNames.has(rememberTool.name) ? [rememberTool] : []),
    ...(allowedToolNames.has(contextArtifactReadTool.name) ? [contextArtifactReadTool] : [])
  ];
  const tools = manifestAuthorizedTools
    .sort((left, right) => left.name.localeCompare(right.name, 'en'));
  const promptBlocks = buildPromptBlocks({
    workspacePath: input.workspacePath,
    workflowHint: input.workflowHint,
    explicitSkillContexts: input.explicitSkillContexts,
    referencedFileContexts: input.referencedFileContexts,
    researchProjectId: input.researchProjectId,
    taskContract: input.taskContract,
    allowedToolNames: input.allowedToolNames,
    tools
  });
  return {
    systemPrompt: serializePromptBlocks(promptBlocks),
    tools,
    memorySources: input.memorySources,
    skillSources:
      input.enabledCapabilities.skills.length === 0 && input.explicitSkillContexts.length === 0 ? [] : ['/skills/'],
    workspaceIdentity
  };
}

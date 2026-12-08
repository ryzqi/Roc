import type { DynamicStructuredTool, ToolSchemaBase } from '@langchain/core/tools';
import type { AnySubAgent, ExecuteResponse } from 'deepagents';
import type { ShellExecutionResult } from '../../../shared/types';
import type { ExecutionGrantProfile } from './execution-grant-broker';

export type { RocFailure as RunFailure } from '../failure';

export type RuntimeSubagent = AnySubAgent;

// Erase concrete tool schema output at collection boundaries without widening to any.
export type StringDynamicStructuredTool = DynamicStructuredTool<ToolSchemaBase, never, unknown, string>;

export type AgentExecuteAdapter = {
  executeAgentCommand(input: {
    command: string;
    cwd?: string;
    toolCallId: string;
    profile: ExecutionGrantProfile;
  }): Promise<
    ExecuteResponse & {
      command: string;
      cwd: string;
      usedRtk: boolean;
      truncated?: boolean;
      bypassReason?: ShellExecutionResult['bypassReason'];
    }
  >;
};

export { DEEP_AGENT_BUILT_IN_TOOLS } from './base-tool-declarations';

import type { DynamicStructuredTool, ToolSchemaBase } from '@langchain/core/tools';
import type { AnySubAgent } from 'deepagents';
import type { ExecutionGrantProfile } from './execution-grant-broker';
import type { CommandSessionResult, CommandSessionView } from './command-session-store';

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
    wait?: 'completion' | 'started';
  }): Promise<CommandSessionResult | CommandSessionView>;
  readCommandSession?(input: {sessionId: string; wait: boolean}): Promise<CommandSessionView>;
  cancelCommandSession?(input: {sessionId: string}): Promise<CommandSessionView>;
};

export { DEEP_AGENT_BUILT_IN_TOOLS } from './base-tool-declarations';

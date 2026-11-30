import { tool, type ToolRuntime } from '@langchain/core/tools';
import { z } from 'zod';
import {
  evaluateShellPolicy,
  ROC_SHELL_COMMAND_SCHEMA_DESCRIPTION,
  ROC_SHELL_CWD_SCHEMA_DESCRIPTION
} from './shell-policy-core';
import { ROC_COMMAND_TOOL_CONTRACTS, type RocCommandProfile, type RocCommandToolName } from './command-tool-contract';
import type { AgentExecuteAdapter, StringDynamicStructuredTool } from './types';

const schema = z.object({
  command: z.string().trim().min(1).describe(ROC_SHELL_COMMAND_SCHEMA_DESCRIPTION),
  cwd: z.string().trim().min(1).optional().describe(ROC_SHELL_CWD_SCHEMA_DESCRIPTION)
}).strict();

export type RocCommandToolOptions = {
  name: RocCommandToolName;
  profile: RocCommandProfile;
  description: string;
};

export function createRocCommandTool(
  adapter: AgentExecuteAdapter,
  options: RocCommandToolOptions
): StringDynamicStructuredTool {
  if (options.name !== ROC_COMMAND_TOOL_CONTRACTS[options.profile].name) {
    throw new Error('command_tool_profile_mismatch');
  }
  return tool(async (request: z.output<typeof schema>, runtime: ToolRuntime) => {
    const verdict = evaluateShellPolicy({ profile: options.profile, command: request.command, cwd: request.cwd });
    if (verdict.verdict === 'deny') {
      throw new Error(verdict.message);
    }
    const result = await adapter.executeAgentCommand({
      command: request.command,
      cwd: request.cwd,
      toolCallId: runtime.toolCallId,
      profile: options.profile
    });
    return JSON.stringify(result, null, 2);
  }, {
    name: options.name,
    description: options.description,
    schema
  });
}

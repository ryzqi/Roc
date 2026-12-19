import { tool, type ToolRuntime } from '@langchain/core/tools';
import { z } from 'zod';
import {
  evaluateShellPolicy,
  ROC_SHELL_COMMAND_SCHEMA_DESCRIPTION,
  ROC_SHELL_CWD_SCHEMA_DESCRIPTION
} from './shell-policy-core';
import { ROC_COMMAND_TOOL_CONTRACTS, type RocCommandProfile } from './command-tool-contract';
import type { AgentExecuteAdapter, StringDynamicStructuredTool } from './types';
import {commandSessionViewSchema} from './command-session-store';
import {defineToolResult} from './tools/definitions/result-contract';

const sessionResult = defineToolResult(commandSessionViewSchema);

export const ROC_COMMAND_SESSION_SCHEMA = z.object({
  command: z.string().trim().min(1).describe(ROC_SHELL_COMMAND_SCHEMA_DESCRIPTION),
  cwd: z.string().trim().min(1).optional().describe(ROC_SHELL_CWD_SCHEMA_DESCRIPTION)
}).strict();
export function createRocCommandTool(
  adapter: AgentExecuteAdapter,
  profile: RocCommandProfile
): StringDynamicStructuredTool {
  const {name, modelDescription} = ROC_COMMAND_TOOL_CONTRACTS[profile];
  return sessionResult.bind(tool(async ({command, cwd}, runtime: ToolRuntime) => {
    const toolCallId = runtime.toolCallId ?? runtime.toolCall?.id;
    if (!toolCallId?.trim() || (runtime.toolCall && (runtime.toolCall.name !== name || runtime.toolCall.id !== toolCallId))) {
      throw new Error('command_call_mismatch');
    }
    const verdict = evaluateShellPolicy({profile, command, cwd});
    if (verdict.verdict === 'deny') throw new Error(verdict.message);
    const result = await adapter.executeAgentCommand({command, cwd, toolCallId, profile, wait: 'completion'});
    return JSON.stringify(sessionResult.parse(result), null, 2);
  }, {name, description: modelDescription, schema: ROC_COMMAND_SESSION_SCHEMA}));
}

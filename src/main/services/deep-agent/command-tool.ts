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
  cwd: z.string().trim().min(1).optional().describe(ROC_SHELL_CWD_SCHEMA_DESCRIPTION),
  wait: z.enum(['completion', 'started']).default('completion').describe('Wait for completion, or return a session ID after starting. Poll or wait using read_command; request cancellation using cancel_command.')
}).strict();
export const ROC_COMMAND_READ_SCHEMA = z.object({
  sessionId: z.string().trim().min(1).describe('Session ID returned by a command in this run.'),
  wait: z.boolean().default(false).describe('Wait for actual termination when true; otherwise read the current state.')
}).strict();
export const ROC_COMMAND_CANCEL_SCHEMA = z.object({
  sessionId: z.string().trim().min(1).describe('Session ID returned by a command in this run.')
}).strict();
export const ROC_COMMAND_READ_DESCRIPTION = 'Read a command session in this run, or wait for its actual termination. Running means no final result is available; not_started means the command was never dispatched; unknown requires reconciliation. Never replay the original command to poll it.';
export const ROC_COMMAND_CANCEL_DESCRIPTION = 'Request cancellation of a command session in this run. Cancellation does not roll back effects or prove termination; use read_command to inspect the resulting state.';

export function createRocCommandTool(
  adapter: AgentExecuteAdapter,
  profile: RocCommandProfile
): StringDynamicStructuredTool {
  const {name, modelDescription} = ROC_COMMAND_TOOL_CONTRACTS[profile];
  return sessionResult.bind(tool(async ({command, cwd, wait}, runtime: ToolRuntime) => {
    const toolCallId = runtime.toolCallId ?? runtime.toolCall?.id;
    if (!toolCallId?.trim() || (runtime.toolCall && (runtime.toolCall.name !== name || runtime.toolCall.id !== toolCallId))) {
      throw new Error('command_call_mismatch');
    }
    const verdict = evaluateShellPolicy({profile, command, cwd});
    if (verdict.verdict === 'deny') throw new Error(verdict.message);
    const result = await adapter.executeAgentCommand({command, cwd, toolCallId, profile, wait});
    return JSON.stringify(sessionResult.parse(result), null, 2);
  }, {name, description: modelDescription, schema: ROC_COMMAND_SESSION_SCHEMA}));
}

export function createRocCommandSessionTools(adapter: AgentExecuteAdapter): StringDynamicStructuredTool[] {
  if (adapter.readCommandSession === undefined || adapter.cancelCommandSession === undefined) return [];
  return [
    sessionResult.bind(tool(async (input: z.output<typeof ROC_COMMAND_READ_SCHEMA>) => JSON.stringify(sessionResult.parse(await adapter.readCommandSession!(input))),
      {name: 'read_command', description: ROC_COMMAND_READ_DESCRIPTION, schema: ROC_COMMAND_READ_SCHEMA})),
    sessionResult.bind(tool(async (input: z.output<typeof ROC_COMMAND_CANCEL_SCHEMA>) => JSON.stringify(sessionResult.parse(await adapter.cancelCommandSession!(input))),
      {name: 'cancel_command', description: ROC_COMMAND_CANCEL_DESCRIPTION, schema: ROC_COMMAND_CANCEL_SCHEMA}))
  ];
}

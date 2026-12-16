import { StateBackend, createFilesystemMiddleware } from 'deepagents';
import { DynamicStructuredTool, tool, type ToolRuntime } from '@langchain/core/tools';
import { z } from 'zod';
import {
  evaluateShellPolicy,
  ROC_SHELL_COMMAND_SCHEMA_DESCRIPTION,
  ROC_SHELL_CWD_SCHEMA_DESCRIPTION
} from './shell-policy-core';
import { ROC_COMMAND_TOOL_CONTRACTS, type RocCommandProfile, type RocCommandToolName } from './command-tool-contract';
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
  const inputSchema = ROC_COMMAND_SESSION_SCHEMA;
  const dispatch = async (request: z.output<typeof inputSchema>, toolCallId: string) => {
    const verdict = evaluateShellPolicy({ profile: options.profile, command: request.command, cwd: request.cwd });
    if (verdict.verdict === 'deny') {
      throw new Error(verdict.message);
    }
    const result = await adapter.executeAgentCommand({
      command: request.command,
      cwd: request.cwd,
      toolCallId,
      profile: options.profile,
      wait: request.wait
    });
    return JSON.stringify(sessionResult.parse(result), null, 2);
  };

  if (options.name === 'execute') {
    // The native backend gets only command. Bind cwd, wait and the grant ID to
    // this invocation, never to mutable state shared across concurrent calls.
    const native = createFilesystemMiddleware({
      tools: ['read_file', 'execute'],
      customToolDescriptions: {execute: options.description},
      backend: runtime => {
        const call = z.object({id: z.string().min(1), name: z.literal('execute'), args: inputSchema})
          .parse('toolCall' in runtime ? runtime.toolCall : undefined);
        return Object.assign(new StateBackend(), {
          id: 'roc-isolated-write',
          async execute(command: string) {
            if (command !== call.args.command) throw new Error('command_call_mismatch');
            const output = await dispatch(call.args, call.id);
            // The durable JSON receipt contains exitCode and truncation. Keep it parseable.
            return {output, exitCode: null, truncated: false};
          }
        });
      }
    }).tools?.find(candidate => candidate.name === 'execute');
    if (!(native instanceof DynamicStructuredTool)) throw new Error('framework_execute_missing');
    native.schema = inputSchema;
    return sessionResult.bind(native);
  }

  const runtimeTool = tool(async (request, runtime: ToolRuntime) => dispatch(request, runtime.toolCallId), {
    name: options.name,
    description: options.description,
    schema: inputSchema
  });
  return sessionResult.bind(runtimeTool);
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

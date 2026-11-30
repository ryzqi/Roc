import { ToolMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import { ROC_COMMAND_TOOL_CONTRACTS, type RocCommandProfile } from './command-tool-contract';
import { evaluateShellPolicy, type ShellPolicyVerdict } from './shell-policy-core';

type ShellPolicyMiddlewareOptions = { workspacePath?: string | null };
type ToolCallRequest = { toolCall: { args?: unknown; id?: string; name: string } };

/** Early model feedback; the execution broker separately enforces the policy. */
export function createRocShellPolicyMiddleware(options: ShellPolicyMiddlewareOptions = {}) {
  return createMiddleware({
    name: 'RocShellPolicyMiddleware',
    wrapToolCall: async (request, handler) => {
      const verdict = evaluateShellToolCall(request, options.workspacePath ?? null);
      if (verdict.verdict === 'allow') return await handler(request);
      return new ToolMessage({
        tool_call_id: request.toolCall.id === undefined ? 'unknown-tool-call' : request.toolCall.id,
        name: request.toolCall.name,
        content: verdict.message,
        status: 'error'
      });
    }
  });
}

function evaluateShellToolCall(request: ToolCallRequest, workspacePath: string | null): ShellPolicyVerdict {
  const profile = (Object.keys(ROC_COMMAND_TOOL_CONTRACTS) as RocCommandProfile[])
    .find((candidate) => ROC_COMMAND_TOOL_CONTRACTS[candidate].name === request.toolCall.name);
  if (profile === undefined || !isRecord(request.toolCall.args)) return { verdict: 'allow' };
  const command = request.toolCall.args.command;
  if (typeof command !== 'string') return { verdict: 'allow' };
  const cwd = request.toolCall.args.cwd;
  return evaluateShellPolicy({ profile, command, cwd: typeof cwd === 'string' ? cwd : null,
    defaultCwd: workspacePath });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

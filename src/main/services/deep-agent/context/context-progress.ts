import { AIMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { isRecord } from '../../../../shared/records';
import { isContextDigestMessage } from '../../forge-guardrails/context-digest';

export type ContextProgress = { filesTouched: string[]; observations: string[] };

function missingExecutable(text: string): string | undefined {
  return /^([\w.+-]+) not found$/u.exec(text)?.[1] ??
    /(?:^|: )command not found: ([\w.+-]+)$/u.exec(text)?.[1] ??
    /(?:^|: )([\w.+-]+): command not found$/u.exec(text)?.[1];
}

// Match explicit shell diagnostics so different compound commands can report
// the same missing executable without treating their entire output as equal.
export function commandBlocker(tool: string | undefined, content: unknown) {
  if ((tool !== 'run_shell_command' && tool !== 'run_isolated_read_command') || typeof content !== 'string') return null;
  let receipt: unknown;
  try {
    receipt = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isRecord(receipt) || !isRecord(receipt.result) || typeof receipt.result.output !== 'string') return null;
  const details: string[] = [];
  const commands = new Set<string>();
  for (const line of receipt.result.output.split('\n')) {
    const text = line.trim();
    const name = missingExecutable(text);
    if (name) commands.add(name);
    if (name || /no such file or directory|未找到命令|找不到命令/iu.test(text)) details.push(text.slice(0, 256));
    if (details.length === 8) break;
  }
  if (details.length === 0) return null;
  return {detail: details.join(' / ').slice(0, 256), commands: [...commands], cwd: receipt.result.cwd};
}

function inheritProgress(digest: unknown, files: Set<string>, observations: Set<string>): void {
  if (!isRecord(digest)) return;
  if (Array.isArray(digest.filesTouched)) {
    for (const file of digest.filesTouched) if (typeof file === 'string') files.add(file);
  }
  if (Array.isArray(digest.verifications)) {
    for (const item of digest.verifications) {
      if (typeof item === 'string' && item.startsWith('Tool observation: ')) observations.add(item);
    }
  }
}

function writeSucceeded(message: ToolMessage, tool: string): boolean {
  if (message.status === 'error' || (message.name && message.name !== tool)) return false;
  // Older file tools send a text receipt without a status.
  return message.status === 'success' || /^Successfully (wrote|edited|replaced|updated)\b/iu.test(message.text);
}

function reportedBlocker(message: ToolMessage): string | undefined {
  const archived = message.response_metadata.roc_context_artifact;
  if (isRecord(archived) && typeof archived.blocker === 'string') return archived.blocker.slice(0, 256);
  return commandBlocker(message.name, message.content)?.detail;
}

// Carry observed progress independently of the lossy model response. These are
// historical hints only. They never satisfy acceptance, approval or effect checks.
export function collectContextProgress(messages: readonly BaseMessage[]): ContextProgress {
  const files = new Set<string>();
  const observations = new Set<string>();
  const writes = new Map<string, { name: string; path: string }>();
  for (const message of messages) {
    if (isContextDigestMessage(message)) {
      inheritProgress(message.additional_kwargs.roc_context_digest, files, observations);
    } else if (AIMessage.isInstance(message)) {
      for (const call of message.tool_calls ?? []) {
        const path = call.args.file_path ?? call.args.path;
        if (call.id && (call.name === 'write_file' || call.name === 'edit_file') && typeof path === 'string') {
          writes.set(call.id, { name: call.name, path });
        }
      }
    } else if (ToolMessage.isInstance(message)) {
      const write = writes.get(message.tool_call_id);
      if (write && writeSucceeded(message, write.name)) {
        files.add(write.path);
        observations.add(`Tool observation: ${write.name} ${write.path} (${message.tool_call_id})`);
      }
      const missing = reportedBlocker(message);
      if (missing) observations.add(`Tool observation: ${message.name} reported ${missing}`);
    }
  }
  return { filesTouched: [...files].slice(-16), observations: [...observations].slice(-8) };
}

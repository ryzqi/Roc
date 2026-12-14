import { isDeepStrictEqual } from 'node:util';
import type { TokenUsage } from '../../../shared/types';
import type { DeepAgentDomainEvent, DeepAgentDomainRun, DeepAgentInterrupt, DeepAgentSubagentScope } from './deep-agent-stream-adapter';
import * as records from './record-utils';
import { redact, redactUnknown } from './redaction';
import type { ToolOutputProjector } from './tool-output-projection';

type RecordValue = Record<string, unknown>;
type Call = { callId: string; name: string; input: unknown; scope: DeepAgentSubagentScope | null };
type Child = { scope: DeepAgentSubagentScope; parentCallKey: string; finished: boolean };
type TextState = { characters: number; pending: string; released: boolean; suppressed: boolean };

/** Convert only public LangGraph stream modes into Roc's existing durable event protocol. */
export function adaptDeepAgentStream(
  stream: AsyncIterable<unknown>,
  options: { projectToolOutput: ToolOutputProjector }
): DeepAgentDomainRun {
  const output = Promise.withResolvers<string | null>();
  // A consumer may await events before output. Observe failure immediately.
  void output.promise.catch(() => {});
  return { events: translate(stream, options.projectToolOutput, output), output: output.promise };
}

async function* translate(
  stream: AsyncIterable<unknown>,
  project: ToolOutputProjector,
  output: ReturnType<typeof Promise.withResolvers<string | null>>
): AsyncGenerator<DeepAgentDomainEvent> {
  const calls = new Map<string, Call>();
  const children = new Map<string, Child>();
  const ordinals = new Map<string, number>();
  const text = new Map<string, TextState>();
  const reasoning = new Map<string, TextState>();
  const settledMessages = new Set<string>();
  const interrupts = new Map<string, DeepAgentInterrupt>();
  let finalText: string | null = null;
  let completed = false;
  const key = (namespace: readonly string[], id: string) => JSON.stringify([...namespace, id]);
  const scopeFor = (namespace: readonly string[]) => children.get(JSON.stringify(namespace))?.scope ?? null;

  function collectInterrupts(value: unknown): void {
    if (value === undefined) return;
    if (!Array.isArray(value)) throw new Error('agent_stream_interrupts_invalid');
    for (const item of value) {
      const interrupt = record(item, 'agent_stream_interrupt_invalid');
      const id = string(interrupt.id, 'agent_stream_interrupt_id_missing');
      const existing = interrupts.get(id);
      if (existing && !isDeepStrictEqual(existing.payload, interrupt.value)) throw new Error('agent_stream_interrupt_conflict');
      interrupts.set(id, { interruptId: id, payload: interrupt.value });
    }
  }

  function* messageEvents(message: unknown, namespace: string[], final: boolean): Generator<DeepAgentDomainEvent> {
    const value = record(message, 'agent_stream_message_invalid');
    if (!isAssistant(value)) return;
    const messageId = string(value.id, 'agent_stream_message_id_missing');
    const identity = key(namespace, messageId);
    if (settledMessages.has(identity)) return;
    const scope = scopeFor(namespace);
    const usage = readUsage(value.usage_metadata);
    if (usage) yield { type: 'usage', usageKey: identity, usage };
    if (records.isSummarizationMessage(value) || records.isNonAssistantTextMessage(value)) return;
    const summary = records.readMessageContentSummary(value);
    const thoughts = records.readReasoningTextValues(value).join('');
    yield* appendText(text, identity, summary.visibleText, 'text', scope, final);
    if (scope === null) yield* appendText(reasoning, identity, thoughts, 'reasoning', scope, final);
    if (final) { settledMessages.add(identity); text.delete(identity); reasoning.delete(identity); }
  }

  try {
    for await (const raw of stream) {
      if (!Array.isArray(raw) || raw.length !== 3 || !Array.isArray(raw[0]) || !raw[0].every(part => typeof part === 'string')) {
        throw new Error('agent_stream_tuple_invalid');
      }
      const namespace = raw[0] as string[];
      const mode: unknown = raw[1];
      const value: unknown = raw[2];
      if (mode === 'messages') {
        if (!Array.isArray(value) || value.length !== 2) throw new Error('agent_stream_message_tuple_invalid');
        yield* messageEvents(value[0], namespace, false);
        continue;
      }
      const data = record(value, 'agent_stream_data_invalid');
      if (mode === 'updates') {
        collectInterrupts(data.__interrupt__);
        if (namespace.length === 0) for (const update of Object.values(data)) {
          if (!records.isRecord(update) || !Array.isArray(update.messages)) continue;
          const last = update.messages.at(-1);
          if (records.isRecord(last) && isAssistant(last)) finalText = assistantText(last);
        }
        continue;
      }
      if (mode !== 'tasks') throw new Error('agent_stream_mode_unsupported');
      const metadata = records.isRecord(data.metadata) ? data.metadata : {};
      const namespaceKey = JSON.stringify(namespace);
      if (namespace.length > 0 && !children.has(namespaceKey) && typeof metadata.lc_subagent_tool_call_id === 'string') {
        const parentNamespace = namespace.slice(0, -1);
        const parent = scopeFor(parentNamespace);
        const parentKey = JSON.stringify(parentNamespace);
        const ordinal = ordinals.get(parentKey) ?? 0;
        ordinals.set(parentKey, ordinal + 1);
        const name = string(metadata.lc_agent_name, 'agent_stream_subagent_name_missing');
        const scope = { name, ordinalPath: [...(parent?.ordinalPath ?? []), ordinal], path: [...(parent?.path ?? []), `${name}#${ordinal}`] };
        children.set(namespaceKey, { scope, parentCallKey: key(parentNamespace, metadata.lc_subagent_tool_call_id), finished: false });
        yield { type: 'subagent_started', scope };
      }
      const taskId = string(data.id, 'agent_stream_task_id_missing');
      const taskKey = key(namespace, taskId);
      if ('input' in data) {
        const input = records.isRecord(data.input) ? data.input : {};
        // Task results may return their complete input history. Those messages
        // belong to earlier nodes or turns, never to this task's new output.
        if (Array.isArray(input.messages)) for (const message of input.messages) {
          if (records.isRecord(message) && isAssistant(message) && typeof message.id === 'string') {
            settledMessages.add(key(namespace, message.id));
          }
        }
        if (data.name === 'tools' && records.isRecord(input.lg_tool_call)) {
          const tool = input.lg_tool_call;
          const call = { callId: string(tool.id, 'agent_stream_tool_id_missing'), name: string(tool.name, 'agent_stream_tool_name_missing'),
            input: redactUnknown(tool.args), scope: scopeFor(namespace) };
          calls.set(taskKey, call);
          yield { type: 'tool_call_started', ...call };
        }
        continue;
      }
      collectInterrupts(data.interrupts);
      const result = records.isRecord(data.result) ? data.result : {};
      const messages = Array.isArray(result.messages) ? result.messages : [];
      for (const message of messages) yield* messageEvents(message, namespace, true);
      const call = calls.get(taskKey);
      if (!call) continue;
      calls.delete(taskKey);
      // An interrupt is a suspended operation, never a completed or failed tool.
      if (Array.isArray(data.interrupts) && data.interrupts.length > 0) continue;
      const receipt = messages.find(message => records.isRecord(message) && message.tool_call_id === call.callId);
      const failed = data.error != null || (records.isRecord(receipt) && receipt.status === 'error');
      // Project the public receipt content, not the SDK message envelope/metadata.
      let toolOutput: unknown;
      if (data.error != null) toolOutput = streamErrorText(data.error);
      else if (records.isRecord(receipt)) toolOutput = receipt.content;
      if (toolOutput === undefined) throw new Error('agent_stream_tool_receipt_missing');
      const projected = project({ callId: call.callId, name: call.name, output: toolOutput });
      yield failed ? { type: 'tool_call_failed', ...call, error: projected } : { type: 'tool_call_completed', ...call, output: projected };
      const callKey = key(namespace, call.callId);
      for (const child of children.values()) if (!child.finished && child.parentCallKey === callKey) {
        child.finished = true;
        yield failed ? { type: 'subagent_failed', scope: child.scope,
          error: redact(records.readMessageContentSummary({content: toolOutput}).visibleText || 'subagent_task_failed') }
          : { type: 'subagent_completed', scope: child.scope };
      }
    }
    if (interrupts.size > 0) yield { type: 'run_interrupted', interrupts: [...interrupts.values()] };
    else if (calls.size > 0 || [...children.values()].some(child => !child.finished)) throw new Error('agent_stream_execution_unconfirmed');
    completed = true;
    output.resolve(finalText);
  } catch (error) {
    output.reject(error);
    throw error;
  } finally {
    if (!completed) output.reject(new Error('agent_stream_consumer_closed'));
    calls.clear(); children.clear(); ordinals.clear(); text.clear(); reasoning.clear(); settledMessages.clear(); interrupts.clear();
  }
}

function* appendText(
  states: Map<string, TextState>, identity: string, value: string,
  kind: 'text' | 'reasoning', scope: DeepAgentSubagentScope | null, final: boolean
): Generator<DeepAgentDomainEvent> {
  const state = states.get(identity) ?? { characters: 0, pending: '', released: false, suppressed: false };
  states.set(identity, state);
  if (state.suppressed || value.length === 0 || (final && state.characters > 0)) return;
  state.characters += value.length;
  if (state.released) { yield { type: 'assistant_delta', kind, scope, text: value }; return; }
  state.pending += value;
  const classification = records.classifyStreamedAssistantText(state.pending);
  if (classification === 'non_assistant') { state.suppressed = true; state.pending = ''; return; }
  if (classification === 'pending') {
    if (state.pending.length > 16_384) throw new Error('agent_stream_prefix_limit');
    return;
  }
  state.released = true;
  yield { type: 'assistant_delta', kind, scope, text: state.pending };
  state.pending = '';
}

function streamErrorText(value: unknown): string {
  return redact(records.isRecord(value) && typeof value.message === 'string' ? value.message : String(value));
}

function assistantText(value: RecordValue): string | null {
  if (records.isSummarizationMessage(value) || records.isNonAssistantTextMessage(value)) return null;
  const text = records.readMessageContentSummary(value).visibleText.trim();
  return text.length > 0 && records.classifyStreamedAssistantText(text) === 'assistant' ? text : null;
}

function isAssistant(value: RecordValue): boolean {
  return ['ai', 'AIMessageChunk', 'AIMessage', 'assistant'].includes(String(value.type ?? value.role));
}

function record(value: unknown, code: string): RecordValue {
  if (!records.isRecord(value)) throw new Error(code);
  return value;
}

function string(value: unknown, code: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(code);
  return value;
}

function readUsage(value: unknown): TokenUsage | null {
  if (!records.isRecord(value)) return null;
  const details = records.isRecord(value.input_token_details) ? value.input_token_details : {};
  const count = (number: unknown): number | null => {
    if (number === undefined) return null;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0) throw new Error('agent_stream_usage_invalid');
    return number;
  };
  const usage = { inputTokens: count(value.input_tokens), outputTokens: count(value.output_tokens), totalTokens: count(value.total_tokens),
    cacheReadTokens: count(details.cache_read), cacheCreationTokens: count(details.cache_creation) };
  return Object.values(usage).some(number => number !== null) ? usage : null;
}

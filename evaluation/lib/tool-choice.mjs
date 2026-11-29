import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromJsonSchema } from '@modelcontextprotocol/client';
import { DefaultJsonSchemaValidator } from '@modelcontextprotocol/client/_shims';
import { z } from 'zod';
import { hash } from './common.mjs';

const toolName = z.string().min(1);
const contractSchema = z.strictObject({
  // Each step names interchangeable tools. Dependent steps must appear in separate model rounds.
  steps: z.array(z.array(toolName).min(1)),
  optionalTools: z.array(toolName).default([])
});

export async function scoreToolChoice(transcript, responses, expectation) {
  const { steps, optionalTools } = contractSchema.parse(expectation);
  const requests = transcript.filter(entry => entry.type === 'request');
  if (!requests.length || requests.length !== responses.length) throw new Error('tool_choice_trace_incomplete');
  const validator = new DefaultJsonSchemaValidator();
  const schemas = new Map();
  const proposed = [];
  const roundMetrics = [];
  let matched = 0;
  for (const [index, request] of requests.entries()) {
    const response = responses[index];
    if (request.index !== index || response.request !== index + 1 || request.requestHash !== hash(request.body) ||
        response.requestHash !== request.requestHash || response.responseHash !== hash(response.body) ||
        response.body?.choices?.length !== 1 || response.body.choices[0]?.message?.role !== 'assistant') {
      throw new Error('tool_choice_trace_binding_invalid');
    }
    const tools = request.body.tools ?? [];
    const exposed = new Map(tools.map(tool => [tool.function.name, tool.function.parameters]));
    if (exposed.size !== tools.length) throw new Error('tool_choice_schema_names_ambiguous');
    const calls = response.purpose === 'summary' ? [] : response.body.choices[0].message.tool_calls ?? [];
    const roundCalls = [];
    for (const call of calls) {
      const name = call.function?.name ?? null;
      const schema = exposed.get(name);
      let valid = false;
      if (schema !== undefined && call.type === 'function' && typeof call.function.arguments === 'string') {
        const schemaHash = hash(schema);
        if (!schemas.has(schemaHash)) schemas.set(schemaHash, fromJsonSchema(schema, validator));
        let args;
        try { args = JSON.parse(call.function.arguments); } catch { /* Invalid model arguments. */ }
        if (args !== undefined) valid = !(await schemas.get(schemaHash)['~standard'].validate(args)).issues;
      }
      roundCalls.push({ name, valid, necessary: false });
    }
    const next = roundCalls.find(call => call.valid && steps[matched]?.includes(call.name));
    if (next) {
      next.necessary = true;
      matched++;
    }
    proposed.push(...roundCalls);
    roundMetrics.push({
      purpose: response.purpose ?? 'agent',
      visibleToolCount: exposed.size,
      toolSchemaBytes: Buffer.byteLength(JSON.stringify(tools)),
      inputTokens: response.body.usage?.prompt_tokens ?? null,
      outputTokens: response.body.usage?.completion_tokens ?? null
    });
  }
  const first = proposed[0];
  const unnecessary = proposed.filter(call => call.valid && !call.necessary && !optionalTools.includes(call.name)).length;
  const invalid = proposed.filter(call => !call.valid).length;
  const firstToolCorrect = steps.length === 0 ? first === undefined : Boolean(first?.valid && steps[0].includes(first.name));
  return {
    firstTool: first?.name ?? null,
    firstToolCorrect,
    toolChoicePassed: firstToolCorrect && matched === steps.length && invalid === 0 && unnecessary === 0,
    matchedSteps: matched,
    expectedSteps: steps.length,
    toolCalls: proposed.length,
    invalidCalls: invalid,
    unnecessaryCalls: unnecessary,
    rounds: roundMetrics
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, expectation] = process.argv.slice(2);
  if (!directory || !expectation) throw new Error('usage: node evaluation/lib/tool-choice.mjs TRIAL_DIRECTORY EXPECTATION_JSON');
  const readLines = name => readFileSync(join(directory, name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const score = await scoreToolChoice(readLines('transcript.jsonl'), readLines('responses.jsonl'), JSON.parse(readFileSync(expectation, 'utf8')));
  process.stdout.write(JSON.stringify(score, null, 2) + '\n');
}

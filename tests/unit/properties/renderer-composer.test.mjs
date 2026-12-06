import {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {fc, property, asyncProperty} from '../../property-support.mjs';

let directory, drafts, projectStore, sessionStore;
const projects = ['property-draft-a', 'property-draft-b', 'property-draft-c'];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-draft-properties-'));
  const outfile = join(directory, 'drafts.mjs');
  await build({stdin: {contents: `
    export * as drafts from './src/renderer/assistant/composer-draft';
    export * as projectStore from './src/renderer/project/project-store';
    export * as sessionStore from './src/renderer/assistant/session-store';
  `, resolveDir: process.cwd(), loader: 'ts'}, outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent'});
  ({drafts, projectStore, sessionStore} = await import(outfile));
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});
const clear = () => projects.forEach(project => drafts.clearProjectAssistantComposerDrafts(project));
const write = (project, thread, value) => drafts.updateAssistantComposerDraft(project, thread, () => value);
function read(project, thread) {
  let value;
  drafts.updateAssistantComposerDraft(project, thread, current => {value = current; return current;});
  return value;
}
const text = fc.stringMatching(/^[A-Za-z0-9 ]{1,40}$/);

property(['3b8acb7'], 'composer count capacity rejects growth without evicting drafts and deletion or migration recovers capacity', [
  fc.array(text, {minLength: 128, maxLength: 128}), fc.integer({min: 0, max: 127}), text
], (texts, selected, edited) => {
  clear();
  try {
    assert.equal(drafts.assistantComposerDraftLimits.count, texts.length);
    const originals = texts.map(value => ({text: value, attachments: []}));
    originals.forEach((value, index) => write(projects[index % projects.length], `thread-${index}`, value));
    assert.throws(() => write(projects[0], 'overflow', {text: edited, attachments: []}), /assistant_composer_draft_capacity/u);
    originals.forEach((value, index) => assert.strictEqual(read(projects[index % projects.length], `thread-${index}`), value));
    const project = projects[selected % projects.length], thread = `thread-${selected}`, replacement = {text: edited, attachments: []};
    write(project, thread, replacement);
    drafts.migrateAssistantComposerDraft(project, thread, 'migrated');
    assert.strictEqual(read(project, 'migrated'), replacement);
    assert.equal(read(project, thread).text, '');
    assert.throws(() => write(project, thread, replacement), /assistant_composer_draft_capacity/u);
    drafts.clearAssistantComposerDraft(project, 'migrated');
    write(project, thread, replacement);
    assert.strictEqual(read(project, thread), replacement);
  } finally {clear();}
});

property(['3b8acb7'], 'composer aggregate byte capacity counts image payload and preview while rejected growth keeps original identity', [
  fc.integer({min: 64, max: 4096}), fc.integer({min: 0, max: 100}), text
], (excess, previewPercent, message) => {
  clear();
  try {
    const limit = drafts.assistantComposerDraftLimits.bytes;
    // Each draft is just over half the budget, with the payload split between
    // data and preview. Reading only string lengths avoids decoding huge images.
    const characters = Math.floor(limit / 4) + excess;
    const previewLength = Math.floor(characters * previewPercent / 100);
    const attachment = {kind: 'image', source: 'clipboard', name: 'image.png', mediaType: 'image/png', sizeBytes: 1,
      data: 'd'.repeat(characters - previewLength), previewUrl: 'p'.repeat(previewLength)};
    const original = {text: message, attachments: [attachment]};
    write(projects[0], 'large', original);
    assert.throws(() => write(projects[1], 'large', original), /assistant_composer_draft_capacity/u);
    assert.strictEqual(read(projects[0], 'large'), original);
    assert.throws(() => write(projects[0], 'large', {...original, attachments: [attachment, attachment]}), /assistant_composer_draft_capacity/u);
    assert.strictEqual(read(projects[0], 'large'), original);
    const reduced = {text: message, attachments: []};
    write(projects[0], 'large', reduced);
    write(projects[1], 'large', original);
    assert.strictEqual(read(projects[0], 'large'), reduced);
    assert.strictEqual(read(projects[1], 'large'), original);
  } finally {clear();}
}, {numRuns: 35});

asyncProperty(['3b8acb7'], 'successful project and global thread deletion release exactly matching drafts while failed deletes preserve them', [
  fc.array(fc.record({kind: fc.constantFrom('project', 'thread'), project: fc.integer({min: 0, max: 2}),
    thread: fc.integer({min: 0, max: 4}), ok: fc.boolean(), text}), {minLength: 2, maxLength: 25})
], async operations => {
  clear();
  const expected = new Map(), key = (project, thread) => JSON.stringify([project, thread]);
  const client = {api: {research: {deleteProject: async ({id}) => ({ok: result, data: {deleted: true, id}})},
    tasks: {deleteThread: async () => ({ok: result, data: null})}}};
  let result = false;
  try {
    for (const operation of operations) {
      const project = projects[operation.project], thread = `thread-${operation.thread}`, value = {text: operation.text, attachments: []};
      write(project, thread, value); expected.set(key(project, thread), value);
      // Include the same global thread in another project and a new-thread draft
      // so cleanup must obey the owner dimension rather than clear all retained input.
      const other = projects[(operation.project + 1) % projects.length];
      write(other, thread, value); expected.set(key(other, thread), value);
      write(project, null, value); expected.set(key(project, null), value);
      result = operation.ok;
      if (operation.kind === 'project') await projectStore.deleteProject(client, project);
      else await sessionStore.deleteThread(client, thread);
      if (operation.ok) {
        for (const serialized of expected.keys()) {
          const [owner, conversation] = JSON.parse(serialized);
          if (operation.kind === 'project' ? owner === project : conversation === thread) expected.delete(serialized);
        }
      }
      for (const owner of projects) for (const conversation of [null, ...Array.from({length: 5}, (_, index) => `thread-${index}`)]) {
        const actual = read(owner, conversation), retained = expected.get(key(owner, conversation));
        if (retained) assert.strictEqual(actual, retained);
        else assert.deepEqual(actual, {text: '', attachments: []});
      }
    }
  } finally {clear();}
});

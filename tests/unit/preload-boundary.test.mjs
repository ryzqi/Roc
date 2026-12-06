import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

let directory, api;
before(async () => {
  const fixtures = join(process.cwd(), '.runtime/tmp');
  await mkdir(fixtures, {recursive: true});
  directory = await mkdtemp(join(fixtures, 'preload-boundary-'));
  const outfile = join(directory, 'fixture.mjs');
  await build({stdin: {contents: `
    import './src/preload/index';
    export {transport, ipcRenderer} from 'electron';
    export {ipcRegistry} from './src/shared/ipc-registry';
  `, resolveDir: process.cwd()}, outfile, bundle: true, format: 'esm', platform: 'node',
    packages: 'external', logLevel: 'silent', plugins: [{name: 'synthetic-electron', setup(builder) {
      builder.onResolve({filter: /^electron$/}, () => ({path: 'electron', namespace: 'synthetic-electron'}));
      builder.onLoad({filter: /.*/, namespace: 'synthetic-electron'}, () => ({contents: `
        export const transport = {exposed: new Map(), calls: [], added: [], removed: [], listeners: new Map(),
          result: {ok: true, data: 'main-process-result'}};
        export const contextBridge = {exposeInMainWorld(name, value) {
          if (transport.exposed.has(name)) throw new Error('duplicate bridge');
          transport.exposed.set(name, value);
        }};
        export const webUtils = {getPathForFile: () => ''};
        export const ipcRenderer = {
          async invoke(channel, ...args) {
            transport.calls.push({channel, args});
            return transport.result;
          },
          on(channel, listener) {
            transport.added.push({channel, listener});
            if (!transport.listeners.has(channel)) transport.listeners.set(channel, new Set());
            transport.listeners.get(channel).add(listener);
          },
          off(channel, listener) {
            transport.removed.push({channel, listener});
            transport.listeners.get(channel)?.delete(listener);
          },
          send() {throw new Error('raw send must not be exposed');}
        };
      `}));
    }}]});
  api = await import(pathToFileURL(outfile).href);
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

test('the real preload exposes only registered capabilities and PDF import, never the raw transport', () => {
  const {transport, ipcRegistry, ipcRenderer} = api;
  assert.deepEqual([...transport.exposed.keys()].sort(), ['roc', 'rocPdfDrop']);
  const roc = transport.exposed.get('roc');
  const expected = new Map();
  for (const {domain, method} of [...ipcRegistry.requests, ...ipcRegistry.events]) {
    if (!expected.has(domain)) expected.set(domain, []);
    expected.get(domain).push(method);
  }
  assert.deepEqual(Object.keys(roc).sort(), [...expected.keys()].sort());
  for (const [domain, methods] of expected) {
    assert.deepEqual(Object.keys(roc[domain]).sort(), methods.sort(), domain);
    for (const method of methods) assert.equal(typeof roc[domain][method], 'function', `${domain}.${method}`);
  }
  assert.deepEqual(Object.keys(transport.exposed.get('rocPdfDrop')), ['importPdf']);
  const raw = new Set([ipcRenderer, ...Object.values(ipcRenderer)]);
  const visited = new Set();
  function inspect(value) {
    assert.equal(raw.has(value), false, 'raw IPC object or method crossed the bridge');
    if (!value || !['object', 'function'].includes(typeof value) || visited.has(value)) return;
    visited.add(value);
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      assert.equal(descriptor.get, undefined, 'bridge capabilities must not hide getters');
      if ('value' in descriptor) inspect(descriptor.value);
    }
  }
  for (const value of transport.exposed.values()) inspect(value);
});

test('every request fixes its registered channel even when the caller supplies a channel-like argument', async () => {
  const {transport, ipcRegistry} = api;
  const roc = transport.exposed.get('roc');
  for (const {domain, method, channel} of ipcRegistry.requests) {
    for (const args of [[], ['roc:unregistered:privileged', {channel: 'roc:unregistered:other'}, null]]) {
      const beforeCalls = transport.calls.length;
      const result = roc[domain][method](...args);
      assert.equal(typeof result?.then, 'function', `${domain}.${method} must return a promise`);
      assert.equal(await result, transport.result);
      assert.equal(transport.calls.length, beforeCalls + 1);
      assert.deepEqual(transport.calls.at(-1), {channel, args}, `${domain}.${method}`);
    }
  }
});

test('every event hides the native event and unsubscribes only its own listener', () => {
  const {transport, ipcRegistry, ipcRenderer} = api;
  const roc = transport.exposed.get('roc');
  const nativeEvent = {sender: ipcRenderer, secret: 'native-only'};
  for (const {domain, method, channel} of ipcRegistry.events) {
    const received = [[], []];
    const unsubscribe = received.map(list => roc[domain][method]((...args) => list.push(args)));
    const subscriptions = transport.added.slice(-2);
    assert.ok(subscriptions.every(item => item.channel === channel));
    assert.notEqual(subscriptions[0].listener, subscriptions[1].listener);
    const payload = {event: channel};
    const emit = () => {
      for (const listener of transport.listeners.get(channel)) listener(nativeEvent, payload, 'extra-native-data');
    };
    emit();
    assert.deepEqual(received, [[[payload]], [[payload]]]);
    unsubscribe[0]();
    assert.deepEqual(transport.removed.at(-1), subscriptions[0]);
    emit();
    assert.deepEqual(received, [[[payload]], [[payload], [payload]]]);
    unsubscribe[1]();
    assert.deepEqual(transport.removed.at(-1), subscriptions[1]);
    emit();
    assert.equal(transport.listeners.get(channel).size, 0);
    assert.deepEqual(received, [[[payload]], [[payload], [payload]]]);
  }
});

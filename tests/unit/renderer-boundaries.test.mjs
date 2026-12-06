import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { auditRendererSource, checkRendererBoundaries } from '../../scripts/check-renderer-boundaries.mjs';

const script = resolve('scripts/check-renderer-boundaries.mjs');
const codes = (source, filename) => auditRendererSource(source, filename).map(diagnostic => diagnostic.code);
const rejects = (source, code, filename) => assert.ok(codes(source, filename).includes(code), source);
const accepts = (source, filename) => assert.deepEqual(codes(source, filename), [], source);

async function withProject(files, run) {
  const root = await mkdtemp(join(tmpdir(), 'roc-renderer-boundaries-'));
  try {
    const rendererRoot = join(root, 'src/renderer');
    await mkdir(rendererRoot, { recursive: true });
    await Promise.all(Object.entries(files).map(async ([file, source]) => {
      const target = join(root, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, source);
    }));
    await run(rendererRoot);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('current renderer and reachable shared runtime modules satisfy the boundaries', async () => {
  const result = await checkRendererBoundaries();
  assert.ok(result.files > 0);
  assert.deepEqual(result.diagnostics, []);
});

test('all runtime import forms reject Node/Electron while type-only edges are allowed', () => {
  for (const source of [
    "import fs from 'node:fs';",
    "import 'fs/promises';",
    "import {} from 'electron';",
    "export { readFile } from 'node:fs/promises';",
    "export * from 'electron/main';",
    "export {} from 'node:path';",
    "import fs = require('node:fs');",
    "void import('node:fs');",
    "const moduleName = 'node:' + 'fs'; void import(moduleName);",
    "void import(condition ? 'node:fs' : './safe');"
  ]) rejects(source, 'RENDERER-NATIVE-IMPORT');

  for (const source of [
    "import type { Stats } from 'node:fs';",
    "import { type Stats } from 'node:fs';",
    "export type { Stats } from 'node:fs';",
    "export { type Stats } from 'node:fs';",
    "import type fs = require('node:fs');",
    "type NodeProcess = typeof import('node:process');",
    "// import fs from 'node:fs'\nconst example = \"require('electron')\";"
  ]) accepts(source);
});

test('dynamic import uncertainty fails closed without treating missing template pieces as empty', () => {
  for (const source of [
    'void import(moduleName);',
    'void import(`./views/${name}`);',
    "void import(condition ? 'node:fs' : moduleName);",
    "const a = b; const b = a; void import(a);"
  ]) rejects(source, 'RENDERER-DYNAMIC-IMPORT');
  accepts("const name = './safe'; void import(`${name}`);");
});

test('Vite glob edges require explicit imports, including local meta aliases', () => {
  for (const source of [
    "const modules = import.meta.glob('../shared/*.ts', {eager: true});",
    "const modules = import.meta['glob']('../shared/*.ts');",
    "const meta = import.meta; meta.glob('../shared/*.ts');",
    "const {glob} = import.meta; glob('../shared/*.ts');"
  ]) rejects(source, 'RENDERER-DYNAMIC-IMPORT');
  accepts('const meta = {glob: () => []}; meta.glob();');
});

test('source-text and URL queries are inert while unknown queries retain runtime edges', async () => {
  for (const query of ['raw', 'url', 'unknown', 'raw&custom']) {
    await withProject({
      'src/renderer/app.ts': `import text from '../shared/native.ts?${query}'; console.log(text);`,
      'src/shared/native.ts': "import fs from 'node:fs'; export default fs;"
    }, async root => {
      const result = await checkRendererBoundaries(root);
      if (['raw', 'url'].includes(query)) {
        assert.equal(result.files, 1);
        assert.deepEqual(result.diagnostics, []);
      } else assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 'RENDERER-NATIVE-IMPORT'));
    });
  }
  rejects("import value from 'node:fs?raw';", 'RENDERER-NATIVE-IMPORT');
});

test('the local runtime graph rejects transitive Node dependencies and main/preload implementations', async () => {
  await withProject({
    'src/renderer/app.ts': "import { value } from '../shared/bridge.js'; export { value };",
    'src/shared/bridge.ts': "export { value } from './nested';",
    'src/shared/nested/index.ts': "import fs from 'node:fs'; export const value = fs;"
  }, async root => {
    const result = await checkRendererBoundaries(root);
    assert.equal(result.files, 3);
    assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 'RENDERER-NATIVE-IMPORT'
      && diagnostic.filename.endsWith('/shared/nested/index.ts')));
  });
  for (const target of ['../main/api', '../preload/api', '/src/main/api']) {
    rejects(`import { value } from '${target}';`, 'RENDERER-NATIVE-IMPORT');
  }
  await withProject({
    'src/renderer/app.ts': "import type { Native } from '../shared/native'; export type Value = Native;",
    'src/shared/native.ts': "import fs from 'node:fs'; export type Native = typeof fs;"
  }, async root => {
    const result = await checkRendererBoundaries(root);
    assert.equal(result.files, 1);
    assert.deepEqual(result.diagnostics, []);
  });
});

test('extensionless directory imports include each supported source suffix', async () => {
  for (const suffix of ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']) {
    await withProject({
      'src/renderer/app.ts': "import {value} from '../shared/native'; console.log(value);",
      [`src/shared/native/index.${suffix}`]: "import fs from 'node:fs'; export const value = fs;"
    }, async root => {
      const result = await checkRendererBoundaries(root);
      assert.equal(result.files, 2, suffix);
      assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === 'RENDERER-NATIVE-IMPORT'), suffix);
    });
  }
});

test('Node globals and require aliases are rejected without banning same-named local values', () => {
  for (const source of [
    "require('fs');",
    "const load = require; load('fs');",
    "window.require('fs');",
    'let load; load = require; load("node:fs");',
    'const {require: load} = window; load("node:fs");',
    'let load; load = window.require; load("node:fs");'
  ]) rejects(source, 'RENDERER-REQUIRE');
  for (const source of [
    'process.cwd();', 'Buffer.from("x");', 'console.log(__dirname, __filename);',
    'global.process;', 'window["process"].env;', 'const {Buffer: bytes} = globalThis;'
  ]) rejects(source, 'RENDERER-NODE-GLOBAL');
  for (const source of [
    'function parse(process, Buffer, require) { return [process, Buffer, require("x")]; }',
    'const model = {process: "done", Buffer: "bytes"}; console.log(model.process, model.Buffer);',
    'const process = {cwd() {}}; process.cwd();',
    'class Buffer { process() {} } new Buffer();',
    'function example() { if (true) { var process = {cwd: () => "local"}; } return process.cwd(); }',
    'function example() { for (var Buffer of ["local"]) {} return Buffer; }'
  ]) accepts(source);
});

test('namespace declarations have their own lexical and var scope', () => {
  for (const keyword of ['const', 'var']) {
    const local = `namespace Local { export ${keyword} process = {cwd: () => 'local'}; process.cwd(); }`;
    accepts(local);
    rejects(`${local} process.cwd();`, 'RENDERER-NODE-GLOBAL');
  }
  accepts('namespace Local { const window = {localStorage: "local"}; console.log(window.localStorage); }');
  rejects('namespace Local { const window = {}; } window.localStorage;', 'RENDERER-STORAGE-OWNER');
  rejects('namespace Local { const ipcRenderer = {}; } ipcRenderer.send("x");', 'RENDERER-RAW-IPC');
  accepts('namespace Local { export const process = {cwd: () => "local"}; } namespace Local { process.cwd(); }');
  rejects('namespace Local { const process = {cwd: () => "local"}; } namespace Local { process.cwd(); }', 'RENDERER-NODE-GLOBAL');
  rejects('namespace Local { export const root = window; } namespace Local { root.localStorage; }', 'RENDERER-STORAGE-OWNER');
  rejects('namespace Local { export const process = {cwd: () => "local"}; } namespace Local { process.cwd(); } process.cwd();', 'RENDERER-NODE-GLOBAL');
});

test('local containers, property writes and array patterns retain native aliases', () => {
  for (const source of [
    'const box = {root: window}; box.root.ipcRenderer.send("x");',
    'const box = {nested: {root: window}}; box.nested.root.ipcRenderer.send("x");',
    'const box = condition ? {root: window} : {}; box.root.ipcRenderer.send("x");',
    'const source = {root: window}; const box = {...source}; box.root.ipcRenderer.send("x");',
    'const box = {}; const alias = box; alias.root = window; box.root.ipcRenderer.send("x");',
    'const box = {nested: {}}; box.nested.root = window; box.nested.root.ipcRenderer.send("x");',
    'const box = {}; box.nested.root = window; box.nested = {}; box.nested.root.ipcRenderer.send("x");',
    'const [root] = [window]; root.ipcRenderer.send("x");',
    'const values = [window]; const [root] = values; root.ipcRenderer.send("x");',
    'let root; [root] = [window]; root.ipcRenderer.send("x");',
    'const values = []; values[0] = window; values[0].ipcRenderer.send("x");',
    'const [root = window] = []; root.ipcRenderer.send("x");'
  ]) rejects(source, 'RENDERER-RAW-IPC');
  rejects('const box = {}; box.root = window; box.root.process.cwd();', 'RENDERER-NODE-GLOBAL');
  rejects('let root; [root] = [window]; root.localStorage.getItem("x");', 'RENDERER-STORAGE-OWNER');
  for (const source of [
    'const box = {root: {ipcRenderer: "label"}}; console.log(box.root.ipcRenderer);',
    'const box = {}; box.root = {process: "local"}; console.log(box.root.process);',
    'const [root] = [{localStorage: "text"}]; console.log(root.localStorage);',
    'const box = {}; box.self = box; console.log(box.self.self.localStorage);',
    'function inspect(window) { const box = {root: window}; return box.root.localStorage; }'
  ]) accepts(source);
});

test('direct localStorage access and global aliases have one owner', () => {
  for (const source of [
    'localStorage.getItem("x");',
    'window.localStorage.getItem("x");',
    'globalThis["local" + "Storage"].getItem("x");',
    'const root = window; root.localStorage;',
    'const {window: root} = globalThis; root.localStorage.getItem("x");',
    'const {window: {localStorage: store}} = globalThis; store.getItem("x");',
    'const {localStorage: store} = window; store.getItem("x");',
    'const field = "localStorage"; const {[field]: store} = globalThis;',
    'let store; ({localStorage: store} = self);',
    'let root; root = window; root.localStorage.getItem("x");',
    'let root; ({window: root} = globalThis); root.localStorage;',
    'let first; let second; first = window; second = first; second.localStorage;'
  ]) rejects(source, 'RENDERER-STORAGE-OWNER');
  accepts('window.localStorage.getItem("x");', resolve('src/renderer/app/ui-state.ts'));
  for (const source of [
    'function read(localStorage) { return localStorage.getItem("x"); }',
    'const model = {localStorage: "text"}; model.localStorage;',
    'const {localStorage: text} = model;',
    'function inspect(window) { return window.localStorage; }',
    'type Example = { localStorage: string };'
  ]) accepts(source);
});

test('raw IPC global access is rejected while the typed bridge and ordinary properties pass', () => {
  for (const source of [
    'ipcRenderer.send("x");',
    'window.ipcRenderer.send("x");',
    'const root = window; root["ipcRenderer"].send("x");',
    'let root; root = window; root.ipcRenderer.send("x");',
    'const {ipcRenderer: ipc} = globalThis;'
  ]) rejects(source, 'RENDERER-RAW-IPC');
  accepts('window.roc.projects.list();');
  accepts('const model = {ipcRenderer: "label"}; model.ipcRenderer;');
  accepts('function read(ipcRenderer) { return ipcRenderer; }');
});

test('legacy shell IDs are rejected in JSX literals, constants and dynamic suffixes', () => {
  for (const source of [
    '<div data-testid="research-project" />;',
    '<button data-testid={"chat-" + "send"} />;',
    'const id = "workbench-file"; <div data-testid={id} />;',
    'const id = "settings-view"; <Panel testId={id} />;',
    '<div data-testid={`research-${item.id}`} />;',
    '<div data-testid={active ? "chat-message" : "assistant-message"} />;',
    '<div {...{"data-testid": "research-hidden"}} />;',
    'const props = {testId: "chat-hidden"}; <Panel {...props} />;',
    'const props = {testId: "workbench-hidden"}; <Panel {...{...props}} />;',
    '<Panel {...(active ? {testId: "settings-view"} : {testId: "shell-view"})} />;'
  ]) rejects(source, 'RENDERER-LEGACY-TEST-ID');
  accepts('<div data-testid="sidebar-tab-sessions" />; <Panel testId="mgmt-view-summary" />;');
  accepts('const example = "research-project"; // <div data-testid="chat-send" />');
  accepts('const props = {testId: "sidebar-tab-sessions"}; <Panel {...props} />;');
});

test('Blob URLs are rejected independently of filenames, including URL aliases and destructuring', () => {
  const preview = resolve('src/renderer/canvas/files/FilePreview.tsx');
  for (const source of [
    'URL.createObjectURL(file);',
    'window.URL["createObjectURL"](file);',
    'const api = URL; api.createObjectURL(file);',
    'const {URL: api} = window; api.createObjectURL(file);',
    'const {window: {URL: api}} = globalThis; api.createObjectURL(file);',
    'const {createObjectURL: create} = URL; create(file);'
  ]) rejects(source, 'RENDERER-PREVIEW-URL', preview);
  rejects('URL.createObjectURL(file);', 'RENDERER-PREVIEW-URL', resolve('src/renderer/canvas/DocumentSurface.tsx'));
  rejects('URL.createObjectURL(file);', 'RENDERER-PREVIEW-URL', resolve('src/shared/resource.ts'));
  accepts('const url = resource.previewUrl; // URL.createObjectURL(file)', preview);
  accepts('function render(URL) { return URL.createObjectURL(file); }', preview);
});

test('CLI fails on malformed, empty, missing or unsupported input', async () => {
  await withProject({'src/renderer/broken.ts': 'const value = ;'}, async root => {
    const result = await checkRendererBoundaries(root);
    assert.equal(result.diagnostics[0]?.code, 'RENDERER-SOURCE-UNREADABLE');
    const cli = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /RENDERER-SOURCE-UNREADABLE/u);
  });
  await withProject({}, async root => {
    await assert.rejects(checkRendererBoundaries(root), /No renderer source files/u);
    const empty = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
    assert.equal(empty.status, 1);
    const missing = spawnSync(process.execPath, [script, join(root, 'missing')], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
  });
  const option = spawnSync(process.execPath, [script, '--write'], { encoding: 'utf8' });
  assert.equal(option.status, 1);
  assert.match(option.stderr, /Usage:/u);
});

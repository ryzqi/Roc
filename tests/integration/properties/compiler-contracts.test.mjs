import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {after} from 'node:test';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join, relative, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {build} from 'esbuild';
import {asyncProperty, fc} from '../../property-support.mjs';

const root = process.cwd();
await mkdir(resolve('.runtime/tmp'), {recursive: true});
const directory = await mkdtemp(resolve('.runtime/tmp/property-compiler-'));
after(() => rm(directory, {recursive: true, force: true}));
const bundle = join(directory, 'registry.mjs');
await build({entryPoints: ['src/shared/ipc-registry.ts'], outfile: bundle, bundle: true,
  packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'});
const {ipcRegistry} = await import(pathToFileURL(bundle).href);
const endpoints = ipcRegistry.requests.map(({domain, method}) => ({domain, method}));
const config = JSON.parse(await readFile('tsconfig.json', 'utf8'));
await writeFile(join(directory, 'tsconfig.json'), JSON.stringify({
  extends: resolve('tsconfig.json'),
  include: [...config.include.map(pattern => resolve(pattern)), join(directory, 'consumer.ts')]
}));
const run = promisify(execFile);
const source = file => JSON.stringify(`./${relative(directory, resolve(file))}`);

// Compile the actual application as well as generated consumers. Running only
// bundled JavaScript would miss missing imports, callback narrowing, Buffer
// generics, noUnused diagnostics and the menu-anchor union that these fixed.
asyncProperty(['a9bbe66', '48da634', '041d663', 'e07fa86', '16325d5', 'bbc8e76', '591d5f4', 'bdf452e', '9a37e5b', 'fac2d72'],
  'generated typed consumers and the complete application compile with the locked project configuration',
  [fc.uniqueArray(fc.constantFrom(...endpoints), {minLength: 2, maxLength: 20,
    selector: entry => `${entry.domain}.${entry.method}`}),
  fc.array(fc.record({x: fc.integer(), y: fc.integer(), open: fc.boolean()}), {minLength: 1, maxLength: 8})],
  async (selected, anchors) => {
    const consumer = `
      import type {RefObject} from 'react';
      import type {ContextMenuProps} from ${source('src/renderer/shell/ContextMenu')};
      import type {AnchoredPopoverProps} from ${source('src/renderer/shell/AnchoredPopover')};
      import type {RocPreloadApi} from ${source('src/shared/ipc-registry')};
      import type {CapabilityDescriptor} from ${source('src/main/kernel/types')};
      import {paperIRArtifact, PaperIRRepository} from ${source('src/main/plugins/research/paper-ir-repository')};
      import type {PaperIRV2} from ${source('src/shared/schemas/research-paper-ir-v2')};
      declare const api: RocPreloadApi;
      declare const focus: RefObject<HTMLElement | null>;
      const base = {onOpenChange: (_open: boolean) => {}, label: 'generated', actions: [], children: null};
      ${anchors.map(({x, y, open}, index) => `
        export const coordinate${index} = {...base, open: ${open}, anchor: {x: ${x}, y: ${y}}} satisfies ContextMenuProps;
        export const element${index} = {...base, open: ${open}, returnFocusRef: focus} satisfies ContextMenuProps;
        export const trigger${index} = {...base, open: ${open}, renderTrigger: props => {props.ref(null); return null;}} satisfies ContextMenuProps;
        export const popover${index}: AnchoredPopoverProps[] = [coordinate${index}, element${index}, trigger${index}];
      `).join('\n')}
      // @ts-expect-error A menu requires a coordinate, trigger or focus owner.
      export const missingAnchor: ContextMenuProps = {...base, open: true};
      // @ts-expect-error Coordinate consumers cannot pass string coordinates.
      export const invalidAnchor: ContextMenuProps = {...base, open: true, anchor: {x: '0', y: 0}};
      ${selected.map(({domain, method}, index) => `
        export function request${index}(...args: Parameters<RocPreloadApi[${JSON.stringify(domain)}][${JSON.stringify(method)}]>) {
          const result: ReturnType<RocPreloadApi[${JSON.stringify(domain)}][${JSON.stringify(method)}]> = api[${JSON.stringify(domain)}][${JSON.stringify(method)}](...args);
          return result;
        }
        // @ts-expect-error Every request retains its callable method contract.
        export const invalidMethod${index}: RocPreloadApi[${JSON.stringify(domain)}][${JSON.stringify(method)}] = 123;
      `).join('\n')}
      export const descriptor: CapabilityDescriptor<{text: string}, number> = {
        name: 'generated', version: '1',
        inputSchema: {parse(value: unknown) {return {text: String(value)};}},
        outputSchema: {parse(value: unknown) {return Number(value);}}
      };
      // @ts-expect-error Flattening schema types must not erase parsed output types.
      export const invalidOutput: string = descriptor.outputSchema.parse(null);
      export function paper(repository: PaperIRRepository, ir: PaperIRV2) {
        return repository.read(paperIRArtifact(ir), {documentId: ir.identity.documentId});
      }
      // ES2023 library support is part of the real packaging configuration.
      export const last = [${anchors.map(({x}) => x).join(',')}].findLast(value => Number.isFinite(value));
    `;
    await writeFile(join(directory, 'consumer.ts'), consumer);
    try {
      await run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit',
        '--pretty', 'false', '-p', join(directory, 'tsconfig.json')],
      {cwd: root, timeout: 90_000, maxBuffer: 2 * 1024 * 1024});
    } catch (error) {
      assert.fail(`Locked compiler rejected generated consumers or application sources:\n${error.stdout ?? ''}${error.stderr ?? ''}\n${error.message}`);
    }
  }, {numRuns: 3, timeout: 120_000});

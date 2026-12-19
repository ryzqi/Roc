import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {loadScientificSearchApi, scientificSearchFixture} from '../unit/fixtures/scientific-search-fixture.mjs';
import {unknownExperiment} from '../unit/fixtures/research-test-kit.mjs';
import {anonymousAcademicTransport} from '../fixtures/academic-transport.mjs';

let api, fixture, directory, app, page, prose, providers, bridge, artifact, item;
const calls = [], errors = [];
const artifacts = resolve(process.env.ROC_P5_SCREENSHOT_DIR ?? '.artifacts/writing-checks');
before(async () => {
  api = await loadScientificSearchApi(); fixture = await scientificSearchFixture(api, {embedded: false});
  directory = await mkdtemp(join(tmpdir(), 'roc-writing-checks-ui-')); await mkdir(artifacts, {recursive: true});
  fixture.db.prepare("UPDATE research_projects SET current_stage='writing', language='en' WHERE id=?").run(fixture.project.id);
  fixture.db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='writing'").run(fixture.project.id);
  artifact = fixture.repository.createArtifact({projectId: fixture.project.id, stage: 'writing', kind: 'manuscript', title: 'Saved writing', path: null});
  const chunk = fixture.db.prepare('SELECT id FROM research_knowledge_chunks LIMIT 1').get();
  const evidence = fixture.repository.evidence.capture({projectId: fixture.project.id, chunkId: chunk.id});
  const claim = fixture.repository.evidence.createClaim({projectId: fixture.project.id, artifactId: artifact.id,
    subjectType: 'paragraph', content: 'These results prove that our method works in order to demonstrate it.', status: 'supported', evidenceIds: [evidence.id], experiment: {...unknownExperiment}});
  fixture.repository.manuscripts.saveManuscript({artifactId: artifact.id, sections: [{title: 'Results', claimIds: [claim.id]}]});
  const imported = fixture.repository.library.import([{metadata: fixture.metadata, bibliography: {citationKey: 'fixture', entryType: 'article',
    fields: {title: fixture.metadata.title}, preambles: [], csl: null, title: fixture.metadata.title, authors: fixture.metadata.authors,
    doi: fixture.metadata.doi, publishedYear: 2026, abstract: null, url: null}}], fixture.project.id, {flush: false});
  item = imported.items[0];
  const {ResearchToolchain, ResearchProseLintService, LiteratureSearchService, ReferenceCheckService, createPluginCapabilityAdapter, literatureContext} =
    await importTypeScriptModule('tests/renderer/fixtures/writing-checks-host.ts', {platform: 'node', tempDir: '.runtime/tmp'});
  const tools = new ResearchToolchain(resolve('.runtime/research-toolchain/darwin-arm64'));
  const status = await tools.status(); assert.equal(status.available, true, JSON.stringify(status));
  prose = new ResearchProseLintService(fixture.repository, tools, directory);
  providers = new LiteratureSearchService(async url => Response.json(url.includes('crossref') ? {message: {
    DOI: fixture.metadata.doi, title: [fixture.metadata.title], author: [{given: 'Original', family: 'Author'}], published: {'date-parts': [[2026]]}}} : {
    id: 'https://openalex.org/W123', doi: fixture.metadata.doi, title: fixture.metadata.title,
    authorships: [{author: {display_name: 'Original Author'}}], publication_year: 2026}), undefined, anonymousAcademicTransport);
  const references = new ReferenceCheckService(fixture.repository, providers);
  bridge = createPluginCapabilityAdapter({invokeCapability: async (name, input) => {
    if (name === 'research.prose.lint') return prose.lint(input);
    if (name === 'research.prose.lintTex') return prose.lintTex(input);
    if (name === 'research.library.checkReferences') {
      const context = literatureContext(); assert.equal(context.owner, 'window:46'); assert.equal(context.projectId, input.projectId);
      return references.check(input);
    }
    throw new Error(`Unexpected capability ${name}`);
  }});
  await writeFile(join(fixture.root, 'paper.tex'), String.raw`\section{Results} These results prove that our method works in order to demonstrate it.`);
  await buildViteRenderer({directory, script: `
    import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {WritingChecks} from './src/renderer/artifacts/WritingChecks';
    const root=createRoot(document.getElementById('root'));
    const client={api:{research:Object.fromEntries(['lintManuscript','lintTex','checkReferences'].map(method=>[method,input=>window.fromMain(method,input)]))}};
    let serial=0;window.mount=props=>flushSync(()=>root.render(<WritingChecks key={++serial} client={client} {...props}/>));
    window.unmount=()=>flushSync(()=>root.render(null));
  `, style: 'html,body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,sans-serif}#root{width:min(100%,600px);padding:16px;box-sizing:border-box}'});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1000,height:850}).loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: typeof electronPath === 'string' ? electronPath : process.execPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  await page.exposeFunction('fromMain', async (method, input) => {
    const result = await bridge.invoke(`research.${method}`, [input], 46); calls.push({method, input, result}); return result;
  });
});
after(async () => {
  try {
    await writeFile(join(artifacts, 'result.json'), JSON.stringify({calls, errors, externalBoundary: 'Controlled metadata responses; real packaged Vale, SQLite, PDF and production services.'}, null, 2));
    await app?.close(); await prose?.shutdown(); await providers?.shutdown(); await fixture?.close(); api?.dispose();
  } finally {if (directory) await rm(directory, {recursive: true, force: true});}
  assert.deepEqual(errors, []);
});
const mount = () => page.evaluate(props => window.mount(props), {projectId: fixture.project.id, artifactId: artifact.id});

test('opening is read-only; saved manuscript runs real packaged Vale, returns findings and reuses exact content cache', async () => {
  await mount(); assert.equal(calls.length, 0);
  await page.getByRole('button', {name: '运行写作检查'}).click();
  await expect(page.getByRole('status')).toContainText('检查完成');
  const first = calls.at(-1).result; assert.equal(first.ok, true); assert.equal(first.data.target.kind, 'artifact');
  assert.ok(first.data.findings.length > 0); assert.equal(first.data.cache, 'miss');
  await page.getByRole('button', {name: '运行写作检查'}).click();
  await expect(page.getByRole('status')).toContainText('缓存：hit');
  assert.equal(calls.at(-1).input.expectedHash, first.data.target.contentHash);
  const foreign = await bridge.invoke('research.lintManuscript', [{projectId: 'foreign', artifactId: artifact.id}], 46);
  assert.equal(foreign.ok, false);
  await page.screenshot({path: join(artifacts, 'manuscript.png'), fullPage: true});
});

test('saved TeX reports coverage and rejects stale or escaping paths, then recovers with current saved bytes', async () => {
  await mount(); await page.getByRole('button', {name: '已保存 TeX', exact: true}).click();
  const path = page.getByRole('textbox', {name: '工作区内的 TeX 相对路径'});
  await path.fill('paper.tex'); await page.getByRole('button', {name: '运行写作检查'}).click();
  await expect(page.getByRole('status')).toContainText('检查完成'); assert.equal(calls.at(-1).result.data.target.kind, 'workspace_tex');
  await writeFile(join(fixture.root, 'paper.tex'), String.raw`\section{Results} Obviously, this is definitely the best result.`);
  await page.getByRole('button', {name: '运行写作检查'}).click(); await expect(page.getByTestId('error-blocked')).toBeVisible();
  assert.equal(calls.at(-1).result.ok, false);
  await path.fill('../outside.tex'); await page.getByRole('button', {name: '运行写作检查'}).click();
  await expect(page.getByTestId('error-blocked')).toBeVisible(); assert.equal(calls.at(-1).result.ok, false);
  await path.fill('paper.tex'); await page.getByRole('button', {name: '运行写作检查'}).click();
  await expect(page.getByTestId('error-blocked')).toHaveCount(0); await expect(page.getByRole('status')).toContainText('检查完成');
  await page.screenshot({path: join(artifacts, 'tex.png'), fullPage: true});
});

test('project references return two governed observations without rewriting bibliography; foreign membership is denied', async () => {
  await mount(); await page.getByRole('button', {name: '项目文献元数据', exact: true}).click();
  const original = structuredClone(fixture.repository.library.get(item.id));
  await page.getByRole('textbox', {name: '当前项目文献 ID（逗号分隔，1–10项）'}).fill(item.id);
  await page.getByRole('button', {name: '运行写作检查'}).click(); await expect(page.getByRole('status')).toContainText('核对完成：1篇');
  const report = calls.at(-1).result.data; assert.equal(report.results[0].observations.length, 2);
  assert.deepEqual(report.results[0].observations.map(value => value.verdict), ['consistent', 'consistent']);
  assert.deepEqual(fixture.repository.library.get(item.id), original);
  assert.equal((await bridge.invoke('research.checkReferences', [{projectId: 'foreign', ids: [item.id]}], 46)).ok, false);
  await page.screenshot({path: join(artifacts, 'references.png'), fullPage: true});
});

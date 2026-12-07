import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {Tiktoken} from 'js-tiktoken/lite';
import {makeReport, saveReport, sha256, summarizeRows} from './report-lib.mjs';

const [out, base = 'HEAD'] = process.argv.slice(2);
assert.ok(out?.endsWith('.json') && !existsSync(out) && !existsSync(out.replace(/\.json$/u, '.md')),
  'usage: bench-local-core.mjs <new-report.json> [baseline-ref]');
const ref = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`], {encoding: 'utf8'}).trim();
const modules = {
  layout: 'src/main/plugins/research/pdf-reading-order.ts',
  fusion: 'src/main/plugins/research/pdf-layout-merge.ts',
  context: 'src/main/services/deep-agent/context/context-capacity.ts',
  search: 'src/main/plugins/research/search-normalization.ts'
};
const variants = ['before', 'after'], pairs = 9;
const shapes = [{id: 'typical', bands: 4, lines: 4, iterations: 250}, {id: 'dense', bands: 500, lines: 3, iterations: 1}];
const fixture = {pairs, shapes, pageWidth: 600, randomSeed: 213144, randomPages: 500, mixedFusionChecks: 100, fusionRows: 1800,
  textCountWave: 40, description: 'ASCII workspace-open component plus first Han read; PDF text order; concurrent exact context token counts'};
const before = Object.fromEntries(Object.entries(modules).map(([key, file]) =>
  [key, execFileSync('git', ['show', `${ref}:${file}`], {encoding: 'utf8'})]));
const report = makeReport('roc-local-core-paired', fixture,
  [...Object.values(modules), 'scripts/performance/bench-local-core.mjs', 'scripts/performance/report-lib.mjs']);
report.baseline = {gitSha: ref, sourceHashes: Object.fromEntries(Object.entries(before).map(([key,s]) => [modules[key],sha256(s)]))};
report.measurement = {
  paired: '9 AB/BA alternating pairs. P95 is the max with 9 samples.',
  layout: 'Real layout and PDF fusion stages with synthetic immutable rectangles. Typical layout reports batch time divided by 250. OCR inference, PDF.js and publication are excluded.',
  context: 'One production counter; tokenizer already loaded; 40 concurrent requests for the same previously unseen text. Real tokenizer.',
  startup: 'New Node process per sample; measures search module import, ASCII then first Han search separately; no Electron window.'
};
report.limitations = [
  'Elapsed times are component observations, not a composite app score. Do not sum or average their speedups.',
  'Neither Apple Silicon Electron startup nor OCR/model/network latency is measured.',
  'The layouts are synthetic. The dense stress case is not the typical-paper speed gain.'
];

let seed = fixture.randomSeed;
function random(max) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 2 ** 32 * max);
}
function shuffle(input) {
  for (let i = input.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [input[i], input[j]] = [input[j], input[i]];
  }
  return input;
}
function layout({bands, lines}) {
  const blocks = [];
  for (let band = 0; band < bands; band++) {
    for (let i = 0; i < lines; i++) {
      const y = band * 40 + i * 2;
      blocks.push({id: `L-${band}-${i}`, bbox: [24, y, 267, y + 1]});
      blocks.push({id: `R-${band}-${i}`, bbox: [334, y, 561, y + 1]});
    }
    blocks.push({id: `heading-${band}`, bbox: [24, band * 40 + 18, 561, band * 40 + 22]});
  }
  return shuffle(blocks);
}
function randomLayout() {
  return Array.from({length: random(201)}, (_, i) => {
    const [min, max] = [[20, 298], [317, 580], [20, 580]][random(3)];
    const x = min + random(22), y = random(600);
    return {id: `row-${i % 7}`, bbox: random(30) === 0 ? null :
      [x, y, max - random(22), y + 1 + random(95)], index: i};
  });
}

mkdirSync('.runtime/performance', {recursive: true});
const tmp = mkdtempSync(resolve('.runtime/performance/local-core-'));
const path = (variant, key) => join(tmp, `${variant}-${key}.mjs`);
const compiled = {};
try {
  for (const variant of variants) {
    compiled[variant] = {};
    for (const [key, file] of Object.entries(modules)) {
      await build({entryPoints:[file], outfile:path(variant,key), platform:'node', format:'esm', bundle:true,
        packages:'external', logLevel:'silent', plugins:variant === 'after' ? [] : [{name:'baseline',setup(builder) {
          builder.onLoad({filter:/\.ts$/}, args => {
            const matched = Object.keys(modules).find(k => resolve(modules[k]) === args.path);
            return matched ? {contents:before[matched],loader:'ts',resolveDir:dirname(args.path)} : undefined;
          });
        }}]});
      if (key !== 'search') compiled[variant][key] = await import(pathToFileURL(path(variant,key)));
    }
  }
  for (let i = 0; i < fixture.randomPages; i++) {
    const blocks = randomLayout(), width = i % 2 ? 600 : 950;
    assert.deepEqual(compiled.after.layout.orderPdfBlocks(blocks, width),
      compiled.before.layout.orderPdfBlocks(blocks, width), `layout parity seed index ${i}`);
    if (i < fixture.mixedFusionChecks) {
      const nativeItems = blocks.filter((_, index) => index % 4 !== 0).map(({bbox, index}) => ({
        id:`text-${index}`,text:`Evidence ${index % 4}`,bbox,page:1,itemIndex:index,fontSize:12,direction:index % 3 ? 'ltr' : 'rtl'
      }));
      const regions = blocks.filter((_, index) => index % 4 === 0).map(({bbox, index}) => ({
        score:.85,block:{id:`OCR-${index}`,kind:index % 8 ? 'paragraph' : 'figure',label:'fixture',text:`Evidence ${index % 4}`,
          locator:'page1',imagePath:null,locations:[{page:1,bbox,coordinateOrigin:bbox === null ? null : 'TOPLEFT'}]}
      }));
      const input = {page:1,width,nativeItems,regions};
      assert.deepEqual(compiled.after.fusion.fusePdfPage(input),compiled.before.fusion.fusePdfPage(input),
        `mixed OCR/native fusion parity at seed index ${i}`);
    }
  }

  async function compare(id, run) {
    const rows = [];
    let outputDigest;
    for (let round = -1; round < pairs; round++) {
      const row = {}, outputs = {};
      for (const variant of round % 2 === 0 ? variants : [...variants].reverse()) {
        const {output, metrics} = await run(variant, round);
        outputs[variant] = output;
        for (const [key, value] of Object.entries(metrics)) row[`${variant}.${key}`] = value;
      }
      assert.deepEqual(outputs.after, outputs.before, `${id}/${round}: exact output parity`);
      outputDigest = sha256(JSON.stringify(outputs.after));
      if (round >= 0) rows.push(row);
    }
    const summary = summarizeRows(rows);
    report.scenarios.push({id, samples: rows, summary, outputDigest,
      speedupP50: Object.fromEntries(Object.keys(summary).filter(key=>key.startsWith('before.') && key.endsWith('Ms'))
        .map(key=>[key.slice(7),summary[key].p50 / summary[key.replace('before.','after.')].p50]))});
  }

  for (const shape of shapes) {
    const blocks = layout(shape);
    await compare(`pdf-layout-${shape.id}`, async variant => {
      let comparisons = 0;
      const started = performance.now();
      let output;
      for (let i = 0; i < shape.iterations; i++) {
        output = compiled[variant].layout.orderPdfBlocks(blocks, fixture.pageWidth, () => {comparisons++;});
      }
      return {output,metrics:{elapsedMs:(performance.now()-started)/shape.iterations,comparisons:comparisons/shape.iterations}};
    });
  }

  const nativeItems = Array.from({length:fixture.fusionRows}, (_, i) => ({
    id:`row-${i}`,text:`evidence row ${i}`, bbox:[10,i * 20,90,i * 20+10],
    page:1,itemIndex:i,fontSize:10,direction:'ltr'
  }));
  await compare('pdf-native-fusion-1800-rows', async variant => {
    const started = performance.now();
    const output = compiled[variant].fusion.fusePdfPage({page:1,width:100,nativeItems,regions:[]});
    return {output,metrics:{elapsedMs:performance.now()-started}};
  });

  await compare('assistant-concurrent-token-count', async (variant, round) => {
    const counter = compiled[variant].context.createContextTokenCounter({
      modelId:'gpt-4o', providerType:'openai_compatible',baseUrl:'https://api.openai.com/v1'
    });
    await counter.countText('Prepare model-selected vocabulary.');
    const input = `round ${round}: ${'Verify the results against independent evidence. 检查论文的图表、引文与限制。\n'.repeat(96)}`;
    let encodes = 0;
    const encode = Tiktoken.prototype.encode;
    Tiktoken.prototype.encode = function (...args) {encodes++; return encode.apply(this,args);};
    try {
      const start = performance.now();
      const output = await Promise.all(Array.from({length:fixture.textCountWave},()=>counter.countText(input)));
      return {output,metrics:{elapsedMs:performance.now()-start,encodes}};
    } finally { Tiktoken.prototype.encode = encode; }
  });

  const startup = `
    const start=performance.now(), a=await import(process.argv[1]), imported=performance.now();
    const ascii=a.searchMatchScore('Machine-learning methods', 'machine learning'), searched=performance.now();
    const han=a.searchMatchScore('注意力機制', 'zhuyili'), done=performance.now();
    console.log(JSON.stringify({output:{ascii,han},metrics:{
      importMs:imported-start, throughAsciiMs:searched-start,throughHanMs:done-start
    }}));`;
  await compare('search-module-cold', async variant => JSON.parse(execFileSync(process.execPath,
    ['--input-type=module','-e',startup,pathToFileURL(path(variant,'search')).href],{encoding:'utf8'})));
  report.status = 'passed';
  console.log(saveReport(out,report));
} catch (error) {
  report.status = 'failed';
  report.failure = {error: String(error)};
  saveReport(out,report);
  throw error;
} finally { rmSync(tmp,{recursive:true,force:true}); }

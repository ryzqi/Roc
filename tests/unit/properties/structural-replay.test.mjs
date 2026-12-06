import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createCanvas} from '@napi-rs/canvas';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';
import {asyncProperty, fc} from '../../property-support.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const {ovisModelIdentitySchema} = await importTypeScriptModule('src/shared/schemas/research-ovis.ts');

asyncProperty(['8cde865'], 'structural replay retains invalid pages and original evidence while continuing later pages',
  [fc.array(fc.boolean(), {maxLength: 4}), fc.stringMatching(/^[A-Za-z0-9 ]{1,40}$/)], async (generated, text) => {
    const root = await mkdtemp(resolve('.runtime/property-structural-replay-'));
    try {
      const input = join(root, 'inference'), output = join(root, 'audit');
      await mkdir(input); await mkdir(join(root, '.runtime'));
      await mkdir(join(root, 'evaluation/ovis-evaluator'), {recursive: true});
      await symlink(resolve('src'), join(root, 'src'), 'dir');
      const config = {modelRevision: ovisModelIdentitySchema.shape.revision.value,
        installationReceiptSha256: hash('synthetic-installation'), inferenceScriptSha256: hash('synthetic-evaluator'),
        settings: {promptSha256: ovisModelIdentitySchema.shape.promptSha256.value}};
      await writeFile(join(root, 'evaluation/ovis-evaluator/paired-inference.json'), JSON.stringify(config));
      const image = join(root, 'page.png'), bytes = createCanvas(100, 100).toBuffer('image/png');
      await writeFile(image, bytes);
      // Always retain the historical failing prefix followed by usable output.
      const validity = [false, ...generated, true], pages = [];
      for (const [index, valid] of validity.entries()) {
        const id = `page-${index}`;
        const parsed = [{category: 'text', content: `Retained ${text}`, bbox: [1, 1, 999, 999]}];
        const raw = valid ? JSON.stringify(parsed) : `[{"content":"truncated-${index}`;
        pages.push({id, image, sha256: hash(bytes), rawSha256: hash(raw), width: 100, height: 100,
          valid, errors: valid ? [] : [`json_invalid:page-${index}`, 'token_budget_exhausted'], generationTokens: 2,
          blockCount: valid ? 1 : null, termination: {finishReason: valid ? 'stop' : 'length', eosObserved: valid, truncated: !valid}});
        await writeFile(join(input, `${id}.raw.txt`), raw);
        await writeFile(join(input, `${id}.tokens.json`), JSON.stringify(valid ? [17, 248046] : [17, 17]));
        if (valid) await writeFile(join(input, `${id}.parsed.json`), JSON.stringify(parsed));
      }
      const original = JSON.stringify({status: 'invalid-output', variant: '8bit', pages, revision: config.modelRevision,
        receiptSha256: config.installationReceiptSha256, evaluatorSha256: config.inferenceScriptSha256,
        promptSha256: config.settings.promptSha256});
      await writeFile(join(input, 'report.json'), original);
      const run = spawnSync(process.execPath, [resolve('scripts/research/verify-ovis-structural-replay.mjs'),
        '--inference', input, '--output', output], {cwd: root, encoding: 'utf8', timeout: 60_000});
      assert.equal(run.status, 1, run.stderr);
      const audit = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
      assert.equal(audit.totalPages, pages.length);
      assert.deepEqual(audit.pages.map(page => page.id), pages.map(page => page.id));
      assert.deepEqual(audit.pages.map(page => page.status), validity.map(valid => valid ? 'passed' : 'failed'));
      for (const [index, page] of audit.pages.entries()) {
        assert.equal(page.rawSha256, pages[index].rawSha256);
        assert.deepEqual(page.inference.errors, pages[index].errors);
        assert.deepEqual(page.inference.termination, pages[index].termination);
        if (!validity[index]) assert.equal(page.error.message, 'research_ovis_replay_invalid_model_output');
      }
      assert.equal(audit.temporaryRemoved, true);
      assert.equal(audit.qualityQualification, false);
      assert.equal(await readFile(join(input, 'report.json'), 'utf8'), original);
    } finally {await rm(root, {recursive: true, force: true});}
  }, {numRuns: 8, timeout: 180_000});

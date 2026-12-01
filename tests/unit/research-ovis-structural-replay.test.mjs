import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, writeFile, rm, stat, symlink} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {createCanvas} from '@napi-rs/canvas';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('structural replay retains invalid pages and original errors while auditing later valid output', async () => {
  const root = await mkdtemp(resolve('.runtime/ovis-replay-test-'));
  try {
    const input = join(root, 'inference'), output = join(root, 'audit'); await mkdir(input);
    // Exercise the current supported identity without relabelling historical inference evidence.
    const {ovisModelIdentitySchema} = await importTypeScriptModule('src/shared/schemas/research-ovis.ts');
    const config = {modelRevision: ovisModelIdentitySchema.shape.revision.value,
      installationReceiptSha256: hash('synthetic-replay-installation'),
      inferenceScriptSha256: hash('synthetic-replay-evaluator'),
      settings: {promptSha256: ovisModelIdentitySchema.shape.promptSha256.value}};
    await mkdir(join(root, 'evaluation', 'ovis-evaluator'), {recursive: true});
    await mkdir(join(root, '.runtime'));
    await writeFile(join(root, 'evaluation', 'ovis-evaluator', 'paired-inference.json'), JSON.stringify(config));
    await symlink(resolve('src'), join(root, 'src'), 'dir');
    const verifier = resolve('scripts/research/verify-ovis-structural-replay.mjs');
    const image = join(root, 'page.png'), imageBytes = createCanvas(100, 100).toBuffer('image/png');
    await writeFile(image, imageBytes);
    const good = [{category: 'text', content: 'Retained evidence', bbox: [1, 1, 999, 999]}];
    const pages = [];
    for (const [id, valid] of [['invalid', false], ['valid', true]]) {
      const raw = valid ? JSON.stringify(good) : '[{"content":"repeated';
      const tokens = valid ? [17, 248046] : [17, 17];
      pages.push({id, image, sha256: hash(imageBytes), rawSha256: hash(raw), width: 100, height: 100,
        valid, errors: valid ? [] : ['json_invalid:Unterminated string', 'token_budget_exhausted'],
        generationTokens: 2, blockCount: valid ? 1 : null,
        termination: {finishReason: valid ? 'stop' : 'length', eosObserved: valid, truncated: !valid}});
      await writeFile(join(input, `${id}.raw.txt`), raw);
      await writeFile(join(input, `${id}.tokens.json`), JSON.stringify(tokens));
      if (valid) await writeFile(join(input, `${id}.parsed.json`), JSON.stringify(good));
    }
    const report = {status: 'invalid-output', variant: '8bit', pages, revision: config.modelRevision,
      receiptSha256: config.installationReceiptSha256, evaluatorSha256: config.inferenceScriptSha256,
      promptSha256: config.settings.promptSha256};
    const encoded = JSON.stringify(report); await writeFile(join(input, 'report.json'), encoded);
    const run = spawnSync(process.execPath, [verifier,
      '--inference', input, '--output', output], {cwd: root, encoding: 'utf8', timeout: 60000});
    assert.equal(run.status, 1, run.stderr);
    const audit = JSON.parse(await readFile(join(output, 'report.json')));
    assert.equal(audit.status, 'failed'); assert.equal(audit.totalPages, 2);
    assert.deepEqual(audit.pages.map(p => p.status), ['failed', 'passed'], JSON.stringify(audit.pages));
    assert.deepEqual(audit.pages[0].inference.errors, pages[0].errors);
    assert.deepEqual(audit.pages[0].inference.termination, pages[0].termination);
    assert.equal(audit.pages[0].rawSha256, pages[0].rawSha256);
    assert.equal(audit.pages[0].error.message, 'research_ovis_replay_invalid_model_output');
    assert.equal(audit.temporaryRemoved, true); assert.equal(audit.qualityQualification, false);
    assert.equal(await readFile(join(input, 'report.json'), 'utf8'), encoded);
    // A committed candidate and intact referenced bytes still require their own diagnostic receipt.
    // Keep the fixture independent of historical, locally retained .artifacts directories.
    const reference = 'synthetic candidate implementation';
    await writeFile(join(root, 'candidate-reference.txt'), reference);
    await writeFile(join(root, 'candidate.json'), JSON.stringify({identities: {
      implementation: {path: 'candidate-reference.txt', sha256: hash(reference)}
    }}));
    const git = args => execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null',
      '-c', 'commit.gpgsign=false', ...args], {stdio: 'pipe'});
    git(['init', '--quiet', '--template=']);
    git(['add', 'candidate.json', 'candidate-reference.txt']);
    git(['-c', 'user.name=Roc Test Fixture', '-c', 'user.email=fixture@roc.invalid',
      'commit', '--quiet', '-m', 'Save candidate fixture']);
    const candidateOutput = join(root, 'candidate-audit');
    const changedIdentity = spawnSync(process.execPath, [verifier,
      '--inference', input, '--output', candidateOutput,
      '--candidate', 'candidate.json'], {cwd: root, encoding: 'utf8', timeout: 60000});
    assert.equal(changedIdentity.status, 1);
    assert.match(changedIdentity.stderr, /diagnostic\.json/u);
    await assert.rejects(stat(candidateOutput), {code: 'ENOENT'});
    // Reach the independent contract validator from a different working directory,
    // without the retired official scorer or any of its dependencies installed.
    const probe = '# synthetic inference implementation\n';
    const manifest = JSON.stringify(pages.map(({id, image, sha256}) => ({id, image, sha256})));
    await writeFile(join(root, 'infer-probe.py'), probe);
    await writeFile(join(root, 'pages.json'), manifest);
    const settings = {temperature: 0, maxTokens: 2, enableThinking: false, minPixels: 10000,
      maxPixels: 10000, seed: 0, repetitionPenalty: 1.05, repetitionContextSize: 20,
      promptSha256: config.settings.promptSha256, formattedPromptSha256: hash('formatted prompt'),
      eosTokenIds: [248046], network: 'denied-by-seatbelt'};
    const candidate = {identities: {
      generatedInference: {path: 'infer-probe.py', sha256: hash(probe)},
      launcher: {path: 'candidate-reference.txt', sha256: hash(reference)}
    }, modelRevision: config.modelRevision, installationReceiptSha256: config.installationReceiptSha256,
    settings, pages: pages.map(({id, sha256}) => ({id, sha256}))};
    const candidateBytes = JSON.stringify(candidate);
    await writeFile(join(root, 'candidate.json'), candidateBytes);
    const candidateReport = JSON.stringify({...report, scope: 'diagnostic-repetition-probe',
      evaluatorSha256: hash(probe), settings, formattedPromptSha256: settings.formattedPromptSha256,
      eosTokenIds: settings.eosTokenIds, network: settings.network});
    await writeFile(join(input, 'report.json'), candidateReport);
    await writeFile(join(root, 'diagnostic.json'), JSON.stringify({status: 'finished', exitCode: 2,
      inferenceStatus: 'invalid-output', validPages: 1, probeSha256: hash(probe),
      launcherSha256: hash(reference), inferenceReportSha256: hash(candidateReport),
      pagesManifestSha256: hash(manifest)}));
    git(['add', 'candidate.json', 'infer-probe.py']);
    git(['-c', 'user.name=Roc Test Fixture', '-c', 'user.email=fixture@roc.invalid',
      'commit', '--quiet', '-m', 'Save complete candidate fixture']);
    const candidateRun = spawnSync(process.execPath, [verifier,
      '--inference', input, '--output', candidateOutput,
      '--candidate', 'candidate.json'], {cwd: root, encoding: 'utf8', timeout: 60000});
    assert.equal(candidateRun.status, 1, candidateRun.stderr);
    const candidateAudit = JSON.parse(await readFile(join(candidateOutput, 'report.json')));
    assert.equal(candidateAudit.candidateSha256, hash(candidateBytes));
    assert.deepEqual(candidateAudit.pages.map(p => p.status), ['failed', 'passed'], JSON.stringify(candidateAudit.pages));
    assert.equal(candidateAudit.temporaryRemoved, true);
    assert.equal(candidateAudit.qualityQualification, false);
    assert.equal(await readFile(join(input, 'report.json'), 'utf8'), candidateReport);
  } finally {await rm(root, {recursive: true, force: true});}
});

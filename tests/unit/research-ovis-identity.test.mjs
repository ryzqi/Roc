import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
const {ovisModelIdentitySchema} = await importTypeScriptModule(
  'src/shared/schemas/research-ovis.ts', {platform: 'node'});
const common = {engine: 'ovisocr3-mlx', groupSize: 64, visionPrecision: 'bfloat16', device: 'metal',
  installationReceiptSha256: 'a'.repeat(64), inferenceSha256: 'b'.repeat(64),
  promptSha256: '1b6139ec72888e087c8af75f2e2dfb78b425e15ae1c1529940b96137613d1db1'};

test('model identity accepts valid installation metadata without a revision or quantization whitelist', () => {
  for (const bits of [3, 4, 6, 8]) {
    const identity = {...common, revision: 'e'.repeat(40), quantization: `${bits}bit`,
      groupSize: 128, visionPrecision: 'float16', promptSha256: 'c'.repeat(64)};
    assert.deepEqual(ovisModelIdentitySchema.parse(identity), identity);
    for (const change of [{quantization: '../4bit'}, {quantization: '0bit'}, {quantization: '17bit'},
      {revision: 'main'}, {groupSize: 0}, {groupSize: 3.5}, {visionPrecision: 'unknown'}, {promptSha256: 'bad'}]) {
      assert.equal(ovisModelIdentitySchema.safeParse({...identity, ...change}).success, false);
    }
  }
});

test('download assets follow the source lock rather than a second model profile', async () => {
  const pin = JSON.parse(await readFile('resources/ovis-ocr/prequantized.lock.json', 'utf8')).model;
  const {ovisDownloadAssets} = await importTypeScriptModule('src/main/plugins/research/ovis-downloads.ts', {platform: 'node'});
  const assets = ovisDownloadAssets().filter(asset => !asset.path.startsWith('wheels/'));
  assert.deepEqual(assets, pin.files.map(file => ({path: `model-${pin.quantization.bits}bit/${file.path}`,
    url: `https://huggingface.co/${pin.repository}/resolve/${pin.revision}/${file.path}`, size: file.size, sha256: file.sha256})));
});

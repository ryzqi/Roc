import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const require = createRequire(import.meta.url);
const builder = createRequire(require.resolve('electron-builder'));
const library = createRequire(builder.resolve('app-builder-lib'));
const tar = library('tar');
const { extractArchive } = library('app-builder-lib/out/util/electronGet.js');
const rebuild = createRequire(library.resolve('@electron/rebuild'));
const nodeGypRoot = dirname(rebuild.resolve('node-gyp/package.json'));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'roc-packaging-archive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  await mkdir(join(source, 'bundle'), { recursive: true });
  await writeFile(join(source, 'bundle', 'node_version.h'), '#define NODE_MAJOR_VERSION 26\n');
  await writeFile(join(source, 'bundle', 'common.gypi'), '{}\n');
  const archive = join(root, 'headers.tar.gz');
  await tar.create({ file: archive, cwd: source, gzip: true, portable: true }, ['bundle']);
  return { root, archive };
}

test('builder creates and extracts a gzip tar using the patched file-based API', async t => {
  const { root, archive } = await fixture(t);
  const output = join(root, 'extracted');
  await extractArchive(archive, output);
  assert.equal(await readFile(join(output, 'node_version.h'), 'utf8'), '#define NODE_MAJOR_VERSION 26\n');
  assert.equal(await readFile(join(output, 'common.gypi'), 'utf8'), '{}\n');
});

test('node-gyp extracts both local and streamed headers with the migrated tar API', async t => {
  const { root, archive } = await fixture(t);
  const bytes = await readFile(archive);
  const version = process.versions.node;
  const archiveName = `node-v${version}-headers.tar.gz`;
  const checksum = `${createHash('sha256').update(bytes).digest('hex')}  ${archiveName}\n`;
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url === `/v${version}/${archiveName}`) response.end(bytes);
    else if (request.url === `/v${version}/SHASUMS256.txt`) response.end(checksum);
    else response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  for (const mode of ['local', 'stream']) {
    const devdir = join(root, mode);
    const args = [join(nodeGypRoot, 'bin', 'node-gyp.js'), 'install', `--target=${version}`, `--devdir=${devdir}`,
      ...(mode === 'local' ? [`--tarball=${archive}`] : [`--dist-url=${url}`])];
    const { stderr } = await execute(process.execPath, args, { timeout: 15_000, env: { ...process.env, NO_PROXY: '127.0.0.1' } });
    assert.match(stderr, /gyp info ok/u);
    assert.equal(await readFile(join(devdir, version, 'node_version.h'), 'utf8'), '#define NODE_MAJOR_VERSION 26\n');
  }
  assert.ok(requests.includes(`/v${version}/${archiveName}`));
  assert.ok(requests.includes(`/v${version}/SHASUMS256.txt`));
});

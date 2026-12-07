#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fetchBytes, withScriptSignal } from './lib/network-read-retry.mjs';

/*
 * Node 的 fetch 不读 `HTTP(S)_PROXY`，只有 `NODE_USE_ENV_PROXY=1` 才让内置的 undici 用代理——
 * 而它只在进程启动时读一次。所以在「机器配了代理、但没设这个变量」时用同一份参数重启自己，
 * 否则下载会以 `UND_ERR_CONNECT_TIMEOUT` 失败，看起来像 GitHub 挂了。
 */
const proxyEnvNames = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'http_proxy', 'HTTP_PROXY'];

/**
 * 重新拉取随包分发的 ripgrep 二进制。
 *
 * 为什么是脚本而不是 `pnpm add @vscode/ripgrep`：Roc 只分发 darwin arm64，二进制必须
 * 与 `electron-builder.yml` 的 `darwin-arm64` 过滤一一对应，且升级时要同时记录版本、上游
 * 网址、许可证与 SHA-256（见 `resources/ripgrep-binaries/ripgrep.lock.json`）。npm 包会把工具链
 * 的完整性交给第三方 postinstall，这里改为对齐 `resources/research-runtime/tools.lock.json`
 * 的做法：锁定文件是真理源，脚本只负责按锁定文件取物并核对。
 *
 * 用法：
 *
 * ```bash
 * pnpm sync:ripgrep             # 按 ripgrep.lock.json 取 darwin-arm64
 * pnpm sync:ripgrep --arch arm64
 * ```
 *
 * 产物：`resources/ripgrep-binaries/darwin-<arch>/rg`（755）。许可证文本已随仓库提交，
 * 因此脚本只取二进制，不覆盖 `licenses/`。
 */

const lockPath = new URL('../resources/ripgrep-binaries/ripgrep.lock.json', import.meta.url);
const outputRoot = fileURLToPath(new URL('../resources/ripgrep-binaries/', import.meta.url));

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Only GET + complete body may retry. Checksums, extraction and installation run once below.
 */
export function download(url, signal) {
  return fetchBytes(url, {signal});
}

function extractBinary(archivePath, tempDir, binaryName) {
  execFileSync('tar', ['-xzf', archivePath, '-C', tempDir], { stdio: 'inherit' });
  const entries = execFileSync('find', [tempDir, '-type', 'f', '-name', binaryName], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.length > 0);
  if (entries.length !== 1) {
    throw new Error(`ripgrep_binary_not_unique:${entries.length}`);
  }
  return readFileSync(entries[0]);
}

export async function syncArchitecture(arch, entry, destinationRoot = outputRoot, signal) {
  const archive = await download(entry.url, signal);
  signal?.throwIfAborted();
  const archiveDigest = sha256(archive);
  if (archiveDigest !== entry.archiveSha256) {
    throw new Error(`ripgrep_archive_sha256_mismatch:${arch}:${archiveDigest}`);
  }
  if (archive.byteLength !== entry.archiveSize) {
    throw new Error(`ripgrep_archive_size_mismatch:${arch}:${archive.byteLength}`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'roc-ripgrep-'));
  try {
    const archivePath = join(tempDir, entry.asset);
    writeFileSync(archivePath, archive);
    const binary = extractBinary(archivePath, tempDir, 'rg');
    const binaryDigest = sha256(binary);
    if (binaryDigest !== entry.binarySha256) {
      throw new Error(`ripgrep_binary_sha256_mismatch:${arch}:${binaryDigest}`);
    }
    const destination = join(destinationRoot, entry.platformDir, 'rg');
    writeFileSync(destination, binary);
    chmodSync(destination, 0o755);
    console.log(`ripgrep ${arch} -> ${destination} (${binary.byteLength} bytes, sha256 ${binaryDigest})`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function readLock() {
  try {
    return JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch (error) {
    throw new Error(`ripgrep_lock_unreadable:${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  if (process.env.NODE_USE_ENV_PROXY !== '1' && proxyEnvNames.some((name) => (process.env[name] ?? '').length > 0)) {
    const reexec = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...argv], {
      stdio: 'inherit', env: {...process.env, NODE_USE_ENV_PROXY: '1'}
    });
    process.exitCode = reexec.status ?? 1;
    return;
  }
  const {values} = parseArgs({args: argv, options: {arch: {type: 'string'}}});
  const lock = readLock();
  const targets = values.arch === undefined ? Object.entries(lock.architectures) : [[values.arch, lock.architectures[values.arch]]];
  if (targets.length === 0 || targets.some(([, entry]) => entry === undefined)) throw new Error(`ripgrep_arch_unknown:${values.arch ?? ''}`);
  if (!existsSync(outputRoot)) throw new Error(`ripgrep_output_missing:${outputRoot}`);
  await withScriptSignal(async signal => {
    for (const [arch, entry] of targets) await syncArchitecture(arch, entry, outputRoot, signal);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}

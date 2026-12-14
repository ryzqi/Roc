import { parse } from '@babel/parser';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { packageJsonPath, projectRoot } from './project-paths.mjs';

export const betterSqlite3ModuleName = 'better-sqlite3';
export const betterSqlite3WorkspaceRequireBase = packageJsonPath;

const probeScriptPath = resolve(projectRoot, 'scripts', 'probe-better-sqlite3.cjs');

function moduleSpecifier(node) {
  if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)) {
    return node.source;
  }
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier' &&
      node.callee.name === 'require' && node.arguments.length === 1) return node.arguments[0];
  return null;
}

function bundledPnpmImports(source) {
  const imports = [];
  const queue = [parse(source, { sourceType: 'unambiguous' }).program];
  while (queue.length > 0) {
    const node = queue.pop();
    if (node === null || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      queue.push(...node);
      continue;
    }
    const specifier = moduleSpecifier(node);
    if (specifier?.type === 'StringLiteral' && specifier.value.includes('node_modules/.pnpm/')) imports.push(specifier);
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'comments' && key !== 'tokens' && value !== null && typeof value === 'object') queue.push(value);
    }
  }
  return imports;
}

export function hasBundledPnpmRelativeImports(source) {
  return typeof source === 'string' && source.includes('node_modules/.pnpm/') && bundledPnpmImports(source).length > 0;
}

export function rewriteBundledPnpmRelativeImports(source) {
  if (typeof source !== 'string' || source.length === 0) {
    throw new Error('rewriteBundledPnpmRelativeImports requires a non-empty source string.');
  }
  let next = source;
  for (const specifier of bundledPnpmImports(source).sort((a, b) => b.start - a.start)) {
    // The locked SDK's two vendored entrypoints are public package roots.
    // Reject new layouts rather than silently dropping arbitrary subpaths.
    const match = /^(?:\.\.\/)+node_modules\/\.pnpm\/[^/]+\/node_modules\/(p-retry\/index\.(?:js|cjs)|p-queue\/dist\/index\.(?:js|cjs))$/u.exec(specifier.value);
    if (match === null) throw new Error(`Unsupported SDK bundled import: ${specifier.value}`);
    const packageName = match[1].split('/')[0];
    next = next.slice(0, specifier.start) + JSON.stringify(packageName) + next.slice(specifier.end);
  }
  return next;
}

export function findLanggraphSdkPackageRoots(targetProjectRoot = projectRoot) {
  if (!existsSync(resolve(targetProjectRoot, 'node_modules'))) return [];
  const workspaceRequire = createRequire(resolve(targetProjectRoot, 'package.json'));
  const graphRequire = createRequire(workspaceRequire.resolve('@langchain/langgraph'));
  return [dirname(graphRequire.resolve('@langchain/langgraph-sdk/package.json'))];
}

function listPackagingCandidateFiles(packageRoot) {
  const files = [];
  const distRoot = resolve(packageRoot, 'dist');
  if (!existsSync(distRoot)) {
    return files;
  }

  const queue = [distRoot];
  while (queue.length > 0) {
    const current = queue.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        // electron-builder already drops nested node_modules; skip vendored trees here.
        if (entry.name === 'node_modules') {
          continue;
        }
        queue.push(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (entry.name.endsWith('.js') || entry.name.endsWith('.cjs') || entry.name.endsWith('.mjs')) {
        files.push(fullPath);
      }
    }
  }
  return files;
}

export function sanitizeLanggraphSdkForPackaging({
  framework,
  projectRoot: targetProjectRoot = projectRoot
}) {
  const packageRoots = findLanggraphSdkPackageRoots(targetProjectRoot);
  const replacements = new Map();

  for (const packageRoot of packageRoots) {
    for (const filePath of listPackagingCandidateFiles(packageRoot)) {
      const original = readFileSync(filePath, 'utf8');
      if (!hasBundledPnpmRelativeImports(original)) {
        continue;
      }

      const rewritten = rewriteBundledPnpmRelativeImports(original);
      if (rewritten === original) {
        throw new Error(`Failed to sanitize bundled pnpm imports in ${filePath}.`);
      }
      if (hasBundledPnpmRelativeImports(rewritten)) {
        throw new Error(`Residual bundled pnpm imports remain in ${filePath}.`);
      }

      replacements.set(filePath, rewritten);
    }
  }

  // electron-builder reads these bytes when writing the ASAR. Keep pnpm's
  // installed files intact even if packaging is interrupted.
  if (replacements.size > 0) {
    const createTransformer = framework.createTransformer?.bind(framework);
    framework.createTransformer = () => {
      const transform = createTransformer?.();
      return file => {
        // The builder can pass the symlinked path instead of Node's resolved path.
        if (file.includes('/@langchain/langgraph-sdk/dist/')) {
          const replacement = replacements.get(realpathSync(file));
          if (replacement !== undefined) return replacement;
        }
        return transform?.(file) ?? null;
      };
    };
  }
  return replacements.size;
}

export function createPackagingEnvironment(baseEnvironment = process.env) {
  const runtimeRoot = resolve(baseEnvironment.ROC_PACKAGING_RUNTIME_DIR ?? join(projectRoot, '.runtime'));
  const localPaths = {
    ELECTRON_BUILDER_CACHE: join(runtimeRoot, 'electron-builder-cache'),
    ELECTRON_CACHE: join(runtimeRoot, 'electron-cache'),
    electron_config_cache: baseEnvironment.electron_config_cache ?? join(runtimeRoot, 'electron-cache'),
    npm_config_cache: join(runtimeRoot, 'npm-cache'),
    XDG_CACHE_HOME: join(runtimeRoot, 'cache'),
    TMPDIR: join(runtimeRoot, 'tmp')
  };
  for (const directory of Object.values(localPaths)) {
    mkdirSync(directory, { recursive: true });
  }
  return {
    ...baseEnvironment,
    ...localPaths,
    // @electron/get 5 uses this opt-in proxy path. Node 26's fetch uses
    // NODE_USE_ENV_PROXY, so keep both download paths enabled by default.
    ELECTRON_GET_USE_PROXY: baseEnvironment.ELECTRON_GET_USE_PROXY ?? '1',
    NODE_USE_ENV_PROXY: baseEnvironment.NODE_USE_ENV_PROXY ?? '1',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false'
  };
}

export function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio ?? 'inherit',
    shell: false
  });
  return result.status === null ? 1 : result.status;
}

export function verifyBetterSqlite3WithElectron({
  label,
  moduleSpecifier = betterSqlite3ModuleName,
  requireBase = betterSqlite3WorkspaceRequireBase,
  projectRoot: targetProjectRoot = projectRoot,
  run = runCommand
}) {
  if (typeof requireBase !== 'string' || requireBase.length === 0) {
    throw new Error(`Missing requireBase for ${betterSqlite3ModuleName} verification.`);
  }

  const verifyStatus = run(
    'pnpm',
    ['exec', 'electron', probeScriptPath, requireBase, moduleSpecifier, label],
    { cwd: targetProjectRoot, env: createPackagingEnvironment() }
  );
  if (verifyStatus !== 0) {
    throw new Error(
      `Electron verify failed for ${label} from ${requireBase} with exit code ${verifyStatus}.`
    );
  }
}

// better-sqlite3 13 与 node-pty 1.1 均为 N-API 模块,包内自带各平台 prebuilds,
// 同一份二进制在 Node 与 Electron 的不同 ABI 下都能加载,因此无需再按 ABI 重建/还原,只需验证 Electron 侧真实可加载。
export function verifyWorkspaceBetterSqlite3(options = {}) {
  verifyBetterSqlite3WithElectron({
    label: 'workspace-better-sqlite3',
    ...options
  });
}

export function resolvePackagedBetterSqlite3RequireBase(resourcesDir) {
  return resolve(resourcesDir, 'app.asar', 'package.json');
}

export function researchToolchainResourcePath(resourcesDir) {
  return resolve(resourcesDir, 'research-toolchain');
}

export function liveResearchToolchainPath(architecture = process.arch, targetProjectRoot = projectRoot) {
  return resolve(targetProjectRoot, '.runtime', 'research-toolchain', `darwin-${architecture}`);
}

export function researchRuntimeSourcePath(targetProjectRoot = projectRoot) {
  return resolve(targetProjectRoot, 'resources', 'research-runtime');
}

export function ripgrepBinariesRoot(targetProjectRoot = projectRoot) {
  return resolve(targetProjectRoot, 'resources', 'ripgrep-binaries');
}

/**
 * 确认**目标架构**的 `rg` 在位，且与 `ripgrep.lock.json` 记录的 SHA-256 一致。
 *
 * 缺二进制**不会**让搜索挂掉（两条调用面都会降级），所以它很容易在打包时被默默漏掉，
 * 用户拿到的是“能跑但慢”的 Roc。把校验放在打包口：漏了就失败，而不是发出去才发现。
 *
 * `architecture` 必须是**要打的那个架构**，不是宿主架构——两者在交叉构建时并不相同。
 * 现在 Roc 只发 arm64，`before-pack` 会先拒掉其他目标架构，这里仍按传入的架构取值，
 * 以免某天再次放开目标架构时静默放一个没进包的二进制过去。
 */
export function assertRipgrepBinaryForPackaging({
  architecture = process.arch,
  projectRoot: targetProjectRoot = projectRoot
} = {}) {
  const root = ripgrepBinariesRoot(targetProjectRoot);
  const lockPath = resolve(root, 'ripgrep.lock.json');
  let lock;
  try {
    lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch (error) {
    throw new Error(`Missing or unreadable ripgrep lock: ${lockPath} (${error instanceof Error ? error.message : String(error)})`);
  }
  const entry = lock?.architectures?.[architecture];
  if (entry === undefined) {
    throw new Error(`ripgrep.lock.json declares no binary for ${architecture}: ${lockPath}`);
  }
  if (typeof entry.binarySha256 !== 'string' || entry.binarySha256.length === 0) {
    throw new Error(`ripgrep.lock.json has no binarySha256 for ${architecture}; the binary would ship unverified: ${lockPath}`);
  }
  const binaryPath = resolve(root, entry.platformDir, 'rg');
  if (!existsSync(binaryPath) || !statSync(binaryPath).isFile()) {
    throw new Error(`Missing bundled ripgrep binary for packaging: ${binaryPath}. Run pnpm sync:ripgrep --arch ${architecture}`);
  }
  const digest = packagedToolchainSha256(binaryPath);
  if (digest !== entry.binarySha256) {
    throw new Error(`Bundled ripgrep binary does not match ${lockPath}: ${binaryPath} (sha256 ${digest})`);
  }
}

export function assertOnnxRuntimeNodeForPackaging({
  architecture = process.arch,
  appRoot = projectRoot
} = {}) {
  if (architecture !== 'arm64') {
    throw new Error(`ONNX Runtime packaging is configured only for darwin/arm64, got ${architecture}.`);
  }
  const nativeRoot = resolve(appRoot, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'darwin', architecture);
  // dyld resolves the install name embedded in the Node-API binding.
  for (const name of ['onnxruntime_binding.node', 'libonnxruntime.1.dylib']) {
    const nativePath = resolve(nativeRoot, name);
    const result = spawnSync('/usr/bin/lipo', ['-archs', nativePath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (result.error || result.status !== 0) {
      throw new Error(`Could not inspect ONNX Runtime architecture for ${nativePath}: ${result.error?.message ?? result.stderr}`);
    }
    const architectures = result.stdout.trim().split(/\s+/u);
    if (architectures.length !== 1 || architectures[0] !== architecture) {
      throw new Error(`ONNX Runtime native file must contain only ${architecture}: ${nativePath} (${result.stdout.trim()})`);
    }
  }
}

function packagedToolchainSha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function isExcludedPackagedResearchPath(relativePath) {
  return relativePath === 'models' || relativePath.startsWith('models/');
}

/**
 * 读一个 JSON 文件，把「文件坏了」变成带错误码的 Error。
 * 打包校验是最后一道门，报错要说清楚哪个文件哪一步。
 */
function readJsonFile(path, code) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`${code}: cannot read ${path} (${error instanceof Error ? error.message : String(error)})`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${code}: invalid JSON in ${path} (${error instanceof Error ? error.message : String(error)})`);
  }
}

function assertResearchToolVersions(manifest, lock, architecture, { root, prepareScript } = {}) {
  const declaredTools = lock?.architectures?.[String(architecture)];
  if (typeof declaredTools !== 'object' || declaredTools === null || Array.isArray(declaredTools)) {
    throw new Error(`Research toolchain lock declares no tools for architecture ${architecture}`);
  }
  const expectedNames = Object.keys(declaredTools).sort();
  const versions = manifest?.versions;
  const actualNames = typeof versions === 'object' && versions !== null && !Array.isArray(versions)
    ? Object.keys(versions).sort()
    : [];
  if (actualNames.length !== expectedNames.length || actualNames.some((name, index) => name !== expectedNames[index])) {
    const rebuild = prepareScript === undefined ? '' : ` Rebuild ${root} with: rtk proxy node ${prepareScript} --arch ${architecture} --output ${root}`;
    throw new Error(
      `Research toolchain manifest tool set mismatch for packaging: manifest=${JSON.stringify(actualNames)} lock=${JSON.stringify(expectedNames)}.${rebuild}`
    );
  }
  for (const name of expectedNames) {
    const expected = lock[`${name}Version`];
    const actual = versions[name];
    if (typeof expected !== 'string' || expected.length === 0 || actual !== expected) {
      const rebuild = prepareScript === undefined ? '' : ` Rebuild ${root} with: rtk proxy node ${prepareScript} --arch ${architecture} --output ${root}`;
      throw new Error(
        `Research toolchain ${name} version mismatch for packaging: manifest=${String(actual)} lock=${String(expected)}.${rebuild}`
      );
    }
  }
}

function packagedPythonArtifact(root) {
  const exactForbiddenPaths = new Set([
    'bin/uv', 'licenses/python-packages.json', 'licenses/uv-MIT.txt', 'licenses/uv-APACHE.txt',
    'locks/pyproject.toml', 'locks/uv.lock', 'pyproject.toml', 'uv.lock'
  ]);
  for (const relativePath of exactForbiddenPaths) {
    if (existsSync(resolve(root, relativePath))) return relativePath;
  }
  const queue = [''];
  while (queue.length > 0) {
    const relativeDir = queue.pop();
    const directory = relativeDir === '' ? root : join(root, relativeDir);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      const lowerName = entry.name.toLowerCase();
      if (
        lowerName === 'python' || lowerName === '__pycache__' || lowerName.includes('matplotlib')
        || lowerName.endsWith('.py') || lowerName.endsWith('.pyc')
      ) return relativePath;
      if (entry.isDirectory() && !entry.isSymbolicLink()) queue.push(relativePath);
    }
  }
  return null;
}

export function assertLiveResearchToolchainForPackaging({
  architecture = process.arch,
  projectRoot: targetProjectRoot = projectRoot
} = {}) {
  const root = liveResearchToolchainPath(architecture, targetProjectRoot);
  const required = [
    'manifest.json',
    'bin/tectonic',
    'bin/vale',
    'bin/typst',
    'bin/pandoc',
    'typescript-experiment-runner.mts',
    'tex/bundle.zip',
    'vale/.vale.ini',
    'licenses/README.md',
    'licenses/sources.json',
    'licenses/csl-CC-BY-SA-3.0.txt',
    'licenses/tectonic-MIT.txt',
    'licenses/typst-APACHE.txt',
    'licenses/vale-MIT.txt',
    'locks/tools.lock.json',
    'locks/tex-bundle-files.txt'
  ];
  for (const relativePath of required) {
    const fullPath = resolve(root, relativePath);
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      const prepareScript = resolve(targetProjectRoot, 'scripts/research/prepare.ts');
      throw new Error(
        `Missing research toolchain for packaging: ${relativePath}. Prepare ${root} before package:mac with: rtk proxy node ${prepareScript} --arch ${architecture} --output ${root}`
      );
    }
  }
  const manifest = readJsonFile(resolve(root, 'manifest.json'), 'research_toolchain_manifest_invalid');
  const sources = researchRuntimeSourcePath(targetProjectRoot);
  const lock = readJsonFile(resolve(sources, 'tools.lock.json'), 'research_toolchain_lock_invalid');
  const prepareScript = resolve(targetProjectRoot, 'scripts/research/prepare.ts');
  assertResearchToolVersions(manifest, lock, architecture, { root, prepareScript });
}

function removeExcludedPackagedResearchPaths(root) {
  const queue = [''];
  while (queue.length > 0) {
    const relativeDir = queue.pop();
    const directory = relativeDir === '' ? root : join(root, relativeDir);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      const fullPath = join(directory, entry.name);
      if (isExcludedPackagedResearchPath(relativePath)) {
        rmSync(fullPath, { recursive: true, force: true });
        continue;
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) queue.push(relativePath);
    }
  }
}

function collectPackagedResearchEntries(root) {
  const entries = [];
  const visit = (relativeDir) => {
    const directory = relativeDir === '' ? root : join(root, relativeDir);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relativePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      if (relativePath === 'manifest.json' || isExcludedPackagedResearchPath(relativePath)) continue;
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        visit(relativePath);
        continue;
      }
      const info = lstatSync(fullPath);
      if (info.isSymbolicLink()) {
        const target = readlinkSync(fullPath);
        if (target.startsWith('/')) {
          throw new Error(`Packaged research toolchain symlink must be relative: ${relativePath}`);
        }
        entries.push({ path: relativePath, type: 'symlink', target });
        continue;
      }
      if (!info.isFile()) {
        throw new Error(`Packaged research toolchain file type invalid: ${relativePath}`);
      }
      const executable = (info.mode & 0o100) !== 0;
      // Signing may change bytes without changing size or mode. Hash the final file.
      entries.push({
        path: relativePath,
        type: 'file',
        size: info.size,
        sha256: packagedToolchainSha256(fullPath),
        executable
      });
    }
  };
  visit('');
  entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return entries;
}

export function finalizePackagedResearchToolchain({
  resourcesDir,
  architecture = process.arch
}) {
  const root = researchToolchainResourcePath(resourcesDir);
  rmSync(resolve(root, 'figure.py'), { force: true });
  rmSync(resolve(root, 'bibliography.py'), { force: true });
  removeExcludedPackagedResearchPaths(root);
  const manifestPath = resolve(root, 'manifest.json');
  const manifest = readJsonFile(manifestPath, 'packaged_toolchain_manifest_invalid');
  if (manifest.platform !== 'darwin' || manifest.architecture !== architecture) {
    throw new Error(`Packaged research toolchain architecture mismatch: ${manifest.architecture}`);
  }
  const lockHashes = { ...manifest.lockHashes };
  delete lockHashes['figure.py'];
  delete lockHashes['bibliography.py'];
  const next = {
    ...manifest,
    lockHashes,
    entries: collectPackagedResearchEntries(root)
  };
  writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

export function verifyPackagedResearchToolchain({
  resourcesDir,
  architecture = process.arch
}) {
  const root = researchToolchainResourcePath(resourcesDir);
  const required = [
    'manifest.json',
    'bin/tectonic',
    'bin/vale',
    'bin/typst',
    'bin/pandoc',
    'typescript-experiment-runner.mts',
    'tex/bundle.zip',
    'vale/.vale.ini',
    'vale/styles/RocAcademic/Hedging.yml',
    'vale/styles/RocAcademicZh/Hedging.yml',
    'vale/styles/config/vocabularies/Roc/accept.txt',
    'licenses/README.md',
    'licenses/sources.json',
    'licenses/csl-CC-BY-SA-3.0.txt',
    'licenses/tectonic-MIT.txt',
    'licenses/typst-APACHE.txt',
    'licenses/vale-MIT.txt',
    'locks/tools.lock.json',
    'locks/tex-bundle-files.txt'
  ];
  for (const relativePath of required) {
    const fullPath = resolve(root, relativePath);
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      throw new Error(`Missing packaged research toolchain file: ${relativePath}`);
    }
  }
  const manifest = readJsonFile(resolve(root, 'manifest.json'), 'packaged_toolchain_manifest_invalid');
  if (manifest.platform !== 'darwin' || manifest.architecture !== architecture) {
    throw new Error(`Packaged research toolchain architecture mismatch: ${manifest.architecture}`);
  }
  const lock = readJsonFile(resolve(root, 'locks/tools.lock.json'), 'packaged_toolchain_lock_invalid');
  assertResearchToolVersions(manifest, lock, architecture);
  const pythonArtifact = packagedPythonArtifact(root);
  if (pythonArtifact !== null) {
    throw new Error(`Packaged research toolchain must not include Python or uv resources: ${pythonArtifact}.`);
  }
  if (existsSync(resolve(root, 'models'))) {
    throw new Error('Packaged research toolchain must not include models.');
  }
  if (existsSync(resolve(root, 'figure.py')) || existsSync(resolve(root, 'bibliography.py'))) {
    throw new Error('Legacy Python scripts must not be packaged.');
  }
}


export function verifyPackagedFileLayout({ resourcesDir }) {
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve('electron-builder'));
  const packagerRequire = createRequire(builderRequire.resolve('app-builder-lib'));
  const { getRawHeader } = packagerRequire('@electron/asar');
  const archive = resolve(resourcesDir, 'app.asar');
  const entries = Object.keys(getRawHeader(archive).header.files).sort();
  const expected = ['dist', 'node_modules', 'package.json'];
  if (entries.length !== expected.length || entries.some((entry, index) => entry !== expected[index])) {
    throw new Error(`Unexpected packaged app files: ${entries.join(', ')}. Only dist, node_modules and package.json may ship.`);
  }
}

export function verifyPackagedBetterSqlite3({
  resourcesDir,
  projectRoot: targetProjectRoot = projectRoot,
  run = runCommand
}) {
  verifyBetterSqlite3WithElectron({
    label: 'packaged-better-sqlite3',
    requireBase: resolvePackagedBetterSqlite3RequireBase(resourcesDir),
    moduleSpecifier: resolve(resourcesDir, 'app.asar', 'node_modules', betterSqlite3ModuleName),
    projectRoot: targetProjectRoot,
    run
  });
}

export function preparePackagedNodePty({ resourcesDir }) {
  prepareNodePtyHelpers({
    packageRoot: resolve(resourcesDir, 'app.asar.unpacked', 'node_modules', 'node-pty')
  });
}

export function prepareWorkspaceNodePty({ projectRoot: targetProjectRoot = projectRoot } = {}) {
  prepareNodePtyHelpers({ packageRoot: resolve(targetProjectRoot, 'node_modules', 'node-pty') });
}

function prepareNodePtyHelpers({ packageRoot }) {
  const prebuildsDir = resolve(packageRoot, 'prebuilds');
  const macPrebuilds = readdirSync(prebuildsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('darwin-'));
  if (macPrebuilds.length === 0) {
    throw new Error(`Missing macOS node-pty prebuilds in ${prebuildsDir}.`);
  }
  for (const entry of macPrebuilds) {
    const helperPath = resolve(prebuildsDir, entry.name, 'spawn-helper');
    chmodSync(helperPath, statSync(helperPath).mode | 0o111);
  }
}

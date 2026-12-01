import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { projectRoot } from './project-paths.mjs';

const pin = JSON.parse(readFileSync(join(projectRoot, 'resources/research-runtime/python-tools.lock.json'), 'utf8'));
export const defaultPythonVersion = pin.defaultPythonVersion;
export const uvVersion = pin.uv.version;
const toolchainRoot = join(projectRoot, '.runtime/python');

/** Developer tools own their downloads inside the checkout, never the user's global uv store. */
export function repositoryPythonEnvironment(source = process.env) {
  const env = Object.fromEntries(Object.entries(source).filter(([key]) =>
    !key.startsWith('UV_') && !key.startsWith('PYTHON') && key !== 'VIRTUAL_ENV' && key !== 'CONDA_PREFIX'));
  return { ...env, UV_CACHE_DIR: join(toolchainRoot, 'cache'),
    UV_PYTHON_INSTALL_DIR: join(toolchainRoot, 'installations'), UV_PYTHON_INSTALL_BIN: '0',
    UV_TOOL_DIR: join(toolchainRoot, 'tools'), UV_TOOL_BIN_DIR: join(toolchainRoot, 'bin'),
    PYTHONDONTWRITEBYTECODE: '1' };
}

let verifiedUv = false;
export function requireRepositoryUv() {
  if (verifiedUv) return 'uv';
  let version;
  try { version = execFileSync('uv', ['--version'], { encoding: 'utf8', env: repositoryPythonEnvironment() }); }
  catch (error) { throw new Error(`Install uv ${uvVersion} before running Python developer commands.`, { cause: error }); }
  if (version.trim().split(/\s+/u)[1] !== uvVersion) throw new Error(`Expected uv ${uvVersion}; found ${version.trim()}`);
  verifiedUv = true;
  return 'uv';
}

function pythonArguments(args, cwd) {
  if (!Array.isArray(args) || args.length === 0 || args.some(arg => typeof arg !== 'string')) {
    throw new Error('Python arguments must specify a .py script or interpreter options.');
  }
  // A script path stays a uv script invocation, so PEP 723 dependencies are honored.
  // Resolve local scripts explicitly: uv must never dispatch another command from PATH.
  if (!args[0].startsWith('-') && extname(args[0]) !== '.py') {
    throw new Error('Expected a .py script or Python interpreter options; alternate commands are not supported.');
  }
  const command = args[0].startsWith('-') ? ['python', '-B', ...args]
    : [resolve(cwd ?? process.cwd(), args[0]), ...args.slice(1)];
  return ['run', '--no-project', '--no-config', '--managed-python', '--python', defaultPythonVersion, '--', ...command];
}

export function runRepositoryPythonSync(args, options = {}) {
  const { env, ...rest } = options;
  const command = pythonArguments(args, options.cwd);
  return execFileSync(requireRepositoryUv(), command, { ...rest, env: repositoryPythonEnvironment(env) });
}

export function spawnRepositoryPythonSync(args, options = {}) {
  const { env, ...rest } = options;
  const command = pythonArguments(args, options.cwd);
  return spawnSync(requireRepositoryUv(), command, { ...rest, env: repositoryPythonEnvironment(env) });
}

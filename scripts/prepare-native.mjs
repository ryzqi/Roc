import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { assertOnnxRuntimeNodeForPackaging, prepareWorkspaceNodePty } from './lib/native-packaging.mjs';
import { projectRoot } from './lib/project-paths.mjs';

// Electron 45 defers its binary download until first import. Complete the
// official checksum-verified install here so development and tests start offline.
const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve('electron/install.js')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY ?? '1',
    electron_config_cache: process.env.electron_config_cache ?? resolve(projectRoot, '.runtime/electron-cache')
  }
});

prepareWorkspaceNodePty();
if (process.platform === 'darwin' && process.arch === 'arm64') {
  assertOnnxRuntimeNodeForPackaging();
}

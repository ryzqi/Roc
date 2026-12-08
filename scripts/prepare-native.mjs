import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  assertOnnxRuntimeNodeForPackaging,
  createPackagingEnvironment,
  prepareWorkspaceNodePty
} from './lib/native-packaging.mjs';

// Electron 45 defers its binary download until first import. Complete the
// official checksum-verified install here so development and tests start offline.
const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve('electron/install.js')], {
  stdio: 'inherit',
  env: createPackagingEnvironment()
});

prepareWorkspaceNodePty();
if (process.platform === 'darwin' && process.arch === 'arm64') {
  assertOnnxRuntimeNodeForPackaging();
}

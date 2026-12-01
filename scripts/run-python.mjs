import { runRepositoryPythonSync } from './lib/python-toolchain.mjs';

if (process.argv.length < 3) {
  console.error('Usage: pnpm python SCRIPT.py [ARGS...] | pnpm python -c CODE | pnpm python --version');
  process.exitCode = 1;
} else {
  try { runRepositoryPythonSync(process.argv.slice(2), { stdio: 'inherit' }); }
  catch (error) {
    if (error.status === undefined) console.error(error.message);
    process.exitCode = Number.isInteger(error.status) && error.status > 0 ? error.status : 1;
  }
}

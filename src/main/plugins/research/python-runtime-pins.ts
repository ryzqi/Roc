import pin from '../../../../resources/research-runtime/python-tools.lock.json';
import previousPin from '../../../../resources/research-runtime/python-tools.legacy-20261110.json';
import { researchContentHash } from './research-files';

export type PythonRuntimePin = typeof pin;
export const currentPythonRuntimeSpecHash = researchContentHash(JSON.stringify(pin));
const previousSpecHash = researchContentHash(JSON.stringify(previousPin));

// Historical pins authorize reuse of already published runtimes only. New
// installations always use python-tools.lock.json; no legacy download occurs.
export function supportedPythonRuntimePin(specHash: string): PythonRuntimePin {
  if (specHash === currentPythonRuntimeSpecHash) return pin;
  if (specHash === previousSpecHash) return previousPin;
  throw new Error('research_python_runtime_spec_unsupported');
}

export const supportedPythonVenvManagers = new Set([previousPin.uv.version, pin.uv.version]);

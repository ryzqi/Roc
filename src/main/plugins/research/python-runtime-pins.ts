import pin from '../../../../resources/research-runtime/python-tools.lock.json';
import { researchContentHash } from './research-files';

export const currentPythonRuntimeSpecHash = researchContentHash(JSON.stringify(pin));

export function assertCurrentPythonRuntimeSpec(specHash: string): void {
  if (specHash !== currentPythonRuntimeSpecHash) throw new Error('research_python_runtime_spec_unsupported');
}

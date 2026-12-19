import {runFrozenV1CLI} from '../../lib/tool-exposure/frozen-v1-cli.mjs';

await runFrozenV1CLI({entry: 'evaluation/lib/tool-exposure/controlled-cli.mjs', method: 'runControlledCLI',
  scope: 'Frozen V1 A–E scripted-round replay; not a V1/V2 complete-task or crash-recovery comparison.'});

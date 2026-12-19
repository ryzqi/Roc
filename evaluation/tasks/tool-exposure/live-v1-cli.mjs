import {runFrozenV1CLI} from '../../lib/tool-exposure/frozen-v1-cli.mjs';

await runFrozenV1CLI({entry: 'evaluation/lib/tool-exposure/live-cli.mjs', method: 'runLiveCLI',
  scope: 'Frozen V1 complete local-agent loops; no full domain holdout or crash-recovery acceptance claim.'});

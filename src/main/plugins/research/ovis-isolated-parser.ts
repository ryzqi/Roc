import {lstat, rm} from 'node:fs/promises';
import {relative} from 'node:path';
import {researchDocumentLimits} from '../../../shared/schemas/research-production';
import type {OvisInstallationManager} from './ovis-installation-manager';
import type {OvisSourceArtifactInput} from './ovis-source-artifact';
import {assertOvisPreparedOutputIdentity, validateOvisPreparedSource, type OvisPreparedSource} from './ovis-stage-contract';
import {runOvisDocumentPages, type OvisWorkerArtifacts} from './ovis-worker';
import {hasUnprovenResearchProcessExit} from './process-exit-state';
import {withOvisDocumentAdmission} from './process-runner';
import {inspectResearchFile} from './research-files';

type Stages<T> = {
  prepare: (input: OvisSourceArtifactInput) => Promise<OvisPreparedSource>;
  finish: (input: OvisSourceArtifactInput, prepared: OvisPreparedSource, artifacts: OvisWorkerArtifacts) => Promise<T>;
  infer?: typeof runOvisDocumentPages;
};

/** Main orchestrates admitted sibling processes; it never decodes source, native text or model output. */
export async function parseIsolatedOvisDocument<T>(input: Omit<OvisSourceArtifactInput, 'installation'>,
  models: Pick<OvisInstallationManager, 'acquire'>, stages: Stages<T>): Promise<T> {
  input.signal.throwIfAborted();
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0 || input.timeoutMs > 2_147_483_647) {
    throw new Error('research_ovis_request_invalid');
  }
  input = {...input, signal: AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)])};
  const wait = input.trace?.start('ovis_document_admission_wait');
  try {
    return await withOvisDocumentAdmission(input.admission, input.signal, async admission => {
      wait?.finish();
      const acquire = () => models.acquire(input.signal);
      const lease = input.trace ? await input.trace.run('ovis_model_verify', acquire) : await acquire();
      return runStages({...input, admission}, lease, stages);
    });
  } catch (error) {
    wait?.fail(error);
    throw error;
  }
}

async function runStages<T>(input: Omit<OvisSourceArtifactInput, 'installation'>,
  lease: Awaited<ReturnType<OvisInstallationManager['acquire']>>, stages: Stages<T>): Promise<T> {
  const request = {...input, installation: lease.installation};
  let release = true, prepared: OvisPreparedSource | undefined;
  try {
    prepared = await validateOvisPreparedSource(await stages.prepare(request), {
      ...input, model: lease.installation.identity
    });
    input.signal.throwIfAborted();
    let completed: {result: T} | undefined;
    await (stages.infer ?? runOvisDocumentPages)({installation: lease.installation, pages: prepared.requests,
      admission: input.admission, signal: input.signal, timeoutMs: input.timeoutMs, trace: input.trace,
      onArtifacts: async artifacts => {
        // Inference admission is released before this callback. Finalization obtains its own lease.
        completed = {result: await stages.finish(request, prepared!, artifacts)};
      }});
    if (!completed) throw new Error('research_ovis_finalizer_missing');
    const source = await inspectResearchFile(prepared.job.root, relative(prepared.job.root, prepared.job.source),
      researchDocumentLimits.maxTotalAssetBytes, input.signal);
    if (source.sha256 !== prepared.job.sourceHash) throw new Error('research_source_changed_during_parse');
    input.signal.throwIfAborted();
    return completed.result;
  } catch (error) {
    if (hasUnprovenResearchProcessExit(error)) release = false;
    else if (prepared) {
      try {
        const exists = await lstat(prepared.job.output).then(() => true, failure => {
          if (failure.code === 'ENOENT') return false;
          throw failure;
        });
        if (exists) {
          await assertOvisPreparedOutputIdentity(prepared);
          await rm(prepared.job.output, {recursive: true});
        }
      } catch (cleanup) {throw new AggregateError([error, cleanup], 'research_ovis_parse_cleanup_failed');}
    }
    // Before prepare returns, its caller owns the unique job directory and cleans only after proven exit.
    throw error;
  } finally {if (release) lease.release();}
}

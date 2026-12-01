import { lstat, readdir, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ResearchPythonEnvironmentSnapshot } from '../../../shared/schemas/research-python-environments';
import { captureNativeCode } from './experiment-native-code';
import { discoverPythonEnvironmentControls } from './experiment-python-controls';
import { pythonEnvironmentLeases } from './python-environment-leases';
import { readResearchFile } from './research-files';
import { ResearchPythonRuntimeStore } from './python-runtime-store';
import type { ResearchRepository } from './repository';

type Options = { runtime?: Pick<ResearchPythonRuntimeStore, 'forExistingInterpreter'> };
const uncertainProcess = new Set(['research_process_kill_failed', 'research_process_supervision_failed', 'research_process_completion_failed']);
const venvMarkers = new Map([['.gitignore', '*'], ['.lock', ''], ['CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55']]);

async function statIfPresent(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

/** Deletes only receipt-bound project venvs. Shared runtime/cache and project declarations are never targets. */
export async function withProjectPythonEnvironmentsRemoved<T>(repository: ResearchRepository, rootPath: string,
  projectId: string, action: () => T, signal: AbortSignal, options: Options = {}): Promise<T> {
  const initial = repository.getProject(projectId), releases: Array<() => void> = [];
  const fence = () => {
    signal.throwIfAborted();
    if (repository.getProject(projectId).workspacePath !== initial.workspacePath) throw new Error('research_python_cleanup_workspace_changed');
  };
  if (repository.pythonEnvironments.listOperations(projectId).some(operation => operation.errorCode !== null && uncertainProcess.has(operation.errorCode))) {
    throw new Error('research_python_cleanup_process_unresolved');
  }
  const latest = new Map<string, ResearchPythonEnvironmentSnapshot>();
  for (const receipt of repository.pythonEnvironments.list({projectId})) latest.set(receipt.snapshot.workspacePath, receipt.snapshot);
  const store = options.runtime ?? new ResearchPythonRuntimeStore(rootPath);
  try {
    // Hold every historical workspace lease through the synchronous database deletion.
    for (const workspace of [...latest.keys()].sort()) releases.push(await pythonEnvironmentLeases.acquire(workspace, 'write', signal));
    fence();
    for (const [workspace, snapshot] of latest) {
      if (await sharedWorkspace(repository, projectId, workspace)) continue;
      fence();
      const directory = await statIfPresent(workspace);
      if (directory === null) continue;
      if (!directory.isDirectory() || directory.isSymbolicLink() || await realpath(workspace) !== workspace) {
        throw new Error('research_python_cleanup_workspace_changed');
      }
      const venv = join(workspace, '.venv'), identity = await statIfPresent(venv);
      if (identity === null) continue;
      if (!identity.isDirectory() || identity.isSymbolicLink() || await realpath(venv) !== venv
        || snapshot.prefix !== venv || snapshot.selectedExecutable !== join(venv, 'bin/python')) {
        throw new Error('research_python_cleanup_environment_changed');
      }
      const config = await readResearchFile(venv, 'pyvenv.cfg', 64 * 1024);
      if (/^\s*version_info\s*=\s*(.*?)\s*$/mu.exec(config.toString('utf8'))?.[1] !== snapshot.version) {
        throw new Error('research_python_cleanup_environment_changed');
      }
      const runtime = await store.forExistingInterpreter(snapshot.version, snapshot.selectedExecutable, signal);
      if (runtime.prefix !== snapshot.basePrefix || runtime.executable !== snapshot.executable
        || runtime.version !== snapshot.managedRuntime.version || runtime.pythonKey !== snapshot.managedRuntime.pythonKey
        || runtime.uvHash !== snapshot.managedRuntime.uvHash || runtime.receiptHash !== snapshot.managedRuntime.receiptHash) {
        throw new Error('research_python_cleanup_runtime_changed');
      }
      const controls = await discoverPythonEnvironmentControls(snapshot.selectedExecutable, signal);
      if (controls.prefix !== venv || controls.basePrefix !== snapshot.basePrefix || controls.executable !== snapshot.executable
        || (await captureNativeCode(controls.codeRoots, signal)).hash !== snapshot.codeHash) {
        throw new Error('research_python_cleanup_environment_changed');
      }
      // bin/lib are covered by codeHash. Do not remove arbitrary data added at the venv root.
      for (const name of await readdir(venv)) {
        if (name === 'bin' || name === 'lib' || name === 'pyvenv.cfg') continue;
        const expected = venvMarkers.get(name);
        if (expected === undefined) throw new Error('research_python_cleanup_unowned_files');
        const marker = await lstat(join(venv, name));
        if (!marker.isFile() || marker.isSymbolicLink() || marker.nlink !== 1 || marker.size > 1024
          || (await readResearchFile(venv, name, 1024)).toString('utf8') !== expected) {
          throw new Error('research_python_cleanup_unowned_files');
        }
      }
      if (!config.equals(await readResearchFile(venv, 'pyvenv.cfg', 64 * 1024))) throw new Error('research_python_cleanup_environment_changed');
      const projects = projectWorkspaces(repository);
      if (await sharedWorkspace(repository, projectId, workspace)) continue;
      const current = await lstat(venv), parent = await lstat(workspace);
      if (current.dev !== identity.dev || current.ino !== identity.ino || !current.isDirectory() || current.isSymbolicLink()
        || parent.dev !== directory.dev || parent.ino !== directory.ino || await realpath(workspace) !== workspace) {
        throw new Error('research_python_cleanup_environment_changed');
      }
      fence();
      if (projects !== projectWorkspaces(repository)) throw new Error('research_python_cleanup_projects_changed');
      await rm(venv, {recursive: true});
    }
    fence();
    return action();
  } finally { for (const release of releases.reverse()) release(); }
}

function projectWorkspaces(repository: ResearchRepository): string {
  return JSON.stringify(repository.listProjects().map(project => [project.id, project.workspacePath]));
}

async function sharedWorkspace(repository: ResearchRepository, projectId: string, workspace: string): Promise<boolean> {
  const projects = repository.listProjects().filter(project => project.id !== projectId);
  for (const project of projects) {
    if (repository.pythonEnvironments.list({projectId: project.id}).some(receipt => receipt.snapshot.workspacePath === workspace)) return true;
    if (project.workspacePath !== null) {
      const selected = await realpath(project.workspacePath).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return resolve(project.workspacePath!);
        throw error;
      });
      if (selected === workspace) return true;
    }
  }
  // A project added or moved during asynchronous path resolution must be checked again.
  const identity = (values: ReturnType<ResearchRepository['listProjects']>) => values.map(project => [project.id, project.workspacePath]);
  if (JSON.stringify(identity(projects)) !== JSON.stringify(identity(repository.listProjects().filter(project => project.id !== projectId)))) {
    throw new Error('research_python_cleanup_projects_changed');
  }
  return false;
}

import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

// Export private assembly seams in the disposable evaluation bundle only. Production
// modules and their imports are otherwise unchanged; never replace tool factories.
export async function loadInventoryRuntime() {
  const directory = await mkdtemp(join(tmpdir(), 'roc-tool-inventory-'));
  try {
    await symlink(resolve(repositoryRoot, 'node_modules'), join(directory, 'node_modules'), 'dir');
    const outfile = join(directory, 'runtime.mjs');
    await build({
      stdin: { contents: `
        export { createExecutorTools } from './src/main/plugins/agent/run-harness';
        export { compileRunCapabilityManifest, bindMcpToolContracts, isRunCapabilityManifestIntegrityValid }
          from './src/main/plugins/agent/run-capability-manifest';
        export { createResearchTools, RESEARCH_TOOL_DESCRIPTORS } from './src/main/plugins/agent/research-tools';
        export { RESEARCH_RUNTIME_TOOL_DESCRIPTORS } from './src/main/plugins/agent/research-batch-runtime';
        export { RESEARCH_TOOL_REPLACEMENTS } from './src/main/plugins/agent/research-tool-compatibility';
        export { BASE_TOOL_DECLARATIONS } from './src/main/services/deep-agent/base-tool-declarations';
        export { assembleContextHarness } from './src/main/services/deep-agent/context/context-assembler';
        export { createMemorySearchTool, createRememberTool } from './src/main/services/deep-agent/context/memory-tools';
        export { createSessionSearchTool } from './src/main/services/deep-agent/context/session-search-tool';
        export { createContextArtifactReadTool } from './src/main/services/deep-agent/context/context-artifact-tool';
        export { createBackgroundTaskTools } from './src/main/services/deep-agent/background-task-tools';
        export { createResolveBackgroundTaskTimeTool } from './src/main/services/deep-agent/background-task-time-tool';
        export { buildDeepAgent, compileDeepAgentBuildPolicy, createDeepAgentSubagentSpecs }
          from './src/main/services/deep-agent/agent-builder';
        export { createRunSubagents, createRoleSubagents } from './src/main/services/deep-agent/subagents';
        export { createToolRolePolicy } from './src/main/services/deep-agent/tools/roles';
        export { createEffectiveToolPolicy, createRocToolExposureMiddleware, PLAN_MODE_BLOCKED_TOOL_NAMES }
          from './src/main/services/deep-agent/model-tool-exposure';
        export { createRunUsageMiddleware } from './src/main/services/deep-agent/run-usage-middleware';
        export { normalizeToolSchema } from './src/main/services/deep-agent/context/context-capacity';
        export { hashToolInput } from './src/main/services/deep-agent/tool-effect-store';
        export { readToolResultContract } from './src/main/services/deep-agent/tools/definitions/result-contract';
        export { createMcpToolContract } from './src/main/plugins/mcp/mcp-tool-contract';
        export { createLangChainTool } from './src/main/plugins/mcp/mcp-client-adapter';
        export { chatRunModeSchema } from './src/shared/schemas/chat';
        export { runExecutionModeSchema } from './src/shared/schemas/agent';
        export { createResearchRoleTools, workerEffectClasses } from './src/main/plugins/research/role-tools';
        export { researchCapabilityToolNames, getResearchStageRoleProfile } from './src/main/plugins/research/role-profiles';
        export { researchStageSchema } from './src/shared/schemas/research';
        export { researchSearchPlanSchema } from './src/shared/schemas/research-search-plan';
        export { searchPlanReviewMarkdown } from './src/main/plugins/research/search-strategy';
        export { createBackend } from './src/main/services/deep-agent/backend';
        export { createCapabilityFilesystemMiddleware } from './src/main/services/deep-agent/framework-capability-middleware';
      `, resolveDir: repositoryRoot },
      outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent',
      plugins: [{ name: 'inventory-private-seams', setup(builder) {
        builder.onLoad({ filter: /[\\/](run-harness|agent-builder|role-tools)\.ts$/ }, async ({ path }) => ({
          loader: 'ts', resolveDir: resolve(path, '..'),
          contents: await readFile(path, 'utf8') + (path.endsWith('run-harness.ts')
            ? '\nexport { createExecutorTools };\n'
            : path.endsWith('role-tools.ts') ? '\nexport { workerEffectClasses };\n'
            : '\nexport { compileDeepAgentBuildPolicy, createDeepAgentSubagentSpecs };\n')
        }));
      } }]
    });
    const api = await import(pathToFileURL(outfile).href);
    return { api, dispose: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

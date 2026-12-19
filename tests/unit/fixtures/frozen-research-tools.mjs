import {parse} from '@babel/parser';
import {execFileSync} from 'node:child_process';
import {dirname, relative, resolve} from 'node:path';
import {frozenV1Commit} from '../../../evaluation/lib/tool-exposure/frozen-v1-source.mjs';

// 历史 handler 只从固定 Git 对象读取，不复制旧产品代码，也不注册到 V2。
// 和当前宿主打包为同一模块图，必须共享权限/操作上下文，不能另建运行时。
const modulePaths = {
  gate: 'src/main/plugins/agent/research-tools.ts',
  role: 'src/main/plugins/research/role-tools.ts',
  workflow: 'src/main/plugins/agent/research-workflow-tools.ts',
  query: 'src/main/plugins/agent/review-query-tools.ts',
  results: 'src/main/plugins/research/role-tool-results.ts'
};

function only(nodes, label) {
  if (nodes.length !== 1) throw new Error(`frozen_research_node_changed:${label}`);
  return nodes[0];
}

function extract(source, kind) {
  const nodes = parse(source, {sourceType: 'module', plugins: ['typescript']}).program.body;
  const text = node => source.slice(node.start, node.end);
  const declarations = nodes.map(node => node.declaration ?? node);
  if (kind === 'workflow') {
    const guidance = only(nodes.filter(node => node.declaration?.id?.name === 'workflowGuidance'), 'workflow guidance');
    // 历史检查读取当前宿主；可操作的下一步也必须指向当前 V2 界面，不重写历史数据。
    const parameters = guidance.declaration.params.map(text).join(', ');
    return source.slice(0, guidance.start) + `
      import {workflowGuidance as currentWorkflowGuidance} from './research-workflow-guidance';
      export function workflowGuidance(${parameters}) {
        const findings = new InspectionFindings();
        const current = currentWorkflowGuidance(data, cycle);
        findings.findings.push(...current.findings);
        findings.nextActions.push(...current.nextActions);
        return findings;
      }
    ` + source.slice(guidance.end);
  }
  const factory = only(declarations.filter(node => node.type === 'FunctionDeclaration' && node.id.name ===
    (kind === 'gate' ? 'createResearchTools' : 'createResearchRoleTools')), kind);
  const imports = nodes.filter(node => node.type === 'ImportDeclaration').map(text).join('\n');
  const parameters = factory.params.map(text).join(', ');
  const local = factory.body.body;
  const variable = (statements, name) => only(statements.filter(node => node.type === 'VariableDeclaration' &&
    node.declarations.some(declaration => declaration.id.name === name)), name);
  const fn = name => text(only(declarations.filter(node => node.type === 'FunctionDeclaration' && node.id.name === name), name));
  if (kind === 'gate') {
    const returned = only(local.filter(node => node.type === 'ReturnStatement'), 'gate return');
    const array = returned.argument.arguments[0];
    const gate = only(array.elements.filter(node => node?.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' && node.callee.object.name === 'gateResult'), 'gate tool');
    const invoke = only(local.filter(node => node.type === 'VariableDeclaration' && node.declarations.some(declaration =>
      declaration.id.type === 'ObjectPattern' && declaration.id.properties.some(property => property.key.name === 'invoke'))), 'invoke');
    return [imports, text(variable(declarations, 'GATE_TOOL_NAME')), text(variable(declarations, 'gateResult')),
      `export function createFrozenGateTools(${parameters}) {`, text(variable(local, 'projectId')), text(invoke),
      ...['workflow', 'gateState', 'gateGraph'].map(name => text(variable(local, name))),
      `return [${text(gate)}];\n}`, fn('summarizeGateOutcome')].join('\n');
  }
  const factories = variable(local, 'factories').declarations[0].init.properties;
  const selected = ['list_python_environments', 'inspect_experiment_environment', 'get_experiment']
    .map(name => text(only(factories.filter(node => node.key.name === name), name)));
  return [imports, `export function createFrozenExperimentReadTools(${parameters}) {`,
    ...['assertActive', 'effects', 'after'].map(name => text(variable(local, name))), 'assertActive();',
    `const factories = {${selected.join(',\n')}};\nreturn Object.values(factories).map(factory => factory());\n}`,
    fn('page'), fn('summarizeExperiment')].join('\n');
}

export function frozenResearchToolsPlugin(root = process.cwd()) {
  return {name: 'frozen-research-contracts', setup(builder) {
    builder.onResolve({filter: /frozen-research-tool-contracts(?:\.ts)?$/}, args => ({
      path: resolve(args.resolveDir, args.path), namespace: 'frozen-research-contract-entry'
    }));
    builder.onLoad({filter: /.*/, namespace: 'frozen-research-contract-entry'}, () => ({contents: `
      export {createFrozenGateTools} from 'roc-frozen-research:gate';
      export {createFrozenExperimentReadTools} from 'roc-frozen-research:role';
      export {createResearchWorkflowTools} from 'roc-frozen-research:workflow';
      export {createReviewQueryTools} from 'roc-frozen-research:query';`, loader: 'ts'}));
    builder.onResolve({filter: /^roc-frozen-research:/}, args => {
      const kind = args.path.slice('roc-frozen-research:'.length);
      if (!Object.hasOwn(modulePaths, kind)) throw new Error(`frozen_research_module_unknown:${kind}`);
      return {path: resolve(root, modulePaths[kind]), namespace: 'frozen-research-contracts'};
    });
    builder.onResolve({filter: /^\./, namespace: 'frozen-research-contracts'}, args => {
      const path = resolve(args.resolveDir, args.path);
      const key = relative(root, path).replaceAll('\\', '/');
      if (key === modulePaths.results || `${key}.ts` === modulePaths.results) {
        return {path: resolve(root, modulePaths.results), namespace: 'frozen-research-contracts'};
      }
    });
    builder.onLoad({filter: /.*/, namespace: 'frozen-research-contracts'}, args => {
      const key = relative(root, args.path).replaceAll('\\', '/');
      const source = execFileSync('git', ['show', `${frozenV1Commit}:${key}`], {cwd: root, encoding: 'utf8'});
      const kind = Object.keys(modulePaths).find(name => modulePaths[name] === key);
      return {contents: ['gate', 'role', 'workflow'].includes(kind) ? extract(source, kind) : source,
        loader: 'ts', resolveDir: dirname(args.path)};
    });
  }};
}

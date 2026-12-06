#!/usr/bin/env node
import { readdir, readFile, stat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from '@babel/parser';

const sourceExtension = /\.[cm]?[jt]sx?$/u;
const declarationFile = /\.d\.[cm]?ts$/u;
const wrappers = new Set(['JSXExpressionContainer', 'TSAsExpression', 'TSSatisfiesExpression',
  'TSNonNullExpression', 'TSTypeAssertion', 'TSInstantiationExpression', 'ParenthesizedExpression']);
const functions = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression',
  'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);
const scopes = new Set(['Program', 'BlockStatement', 'CatchClause', 'ForStatement',
  'ForInStatement', 'ForOfStatement', 'SwitchStatement', 'ClassDeclaration', 'ClassExpression', 'TSModuleBlock']);
const runtimeTypeNodes = new Set(['TSEnumDeclaration', 'TSEnumMember', 'TSModuleDeclaration',
  'TSModuleBlock', 'TSImportEqualsDeclaration', 'TSExternalModuleReference', 'TSExportAssignment',
  'TSParameterProperty']);
const ignoredKeys = new Set(['loc', 'comments', 'tokens', 'errors', 'typeAnnotation',
  'typeParameters', 'returnType', 'superTypeParameters', 'implements']);
const slash = path => path.split(sep).join('/');
const inside = (root, path) => path === root || path.startsWith(root + sep);
const legacyTestId = /^(?:research-|chat-|workbench-|settings-view(?:$|-))/u;
const unknownString = '\u0000';
const nodeGlobals = new Set(['process', 'Buffer', '__dirname', '__filename', 'global']);

function inspectSource(source, filename, { rendererRoot, projectRoot }) {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  const scopeOf = new WeakMap();
  const nodes = [];
  const diagnostics = [];
  const imports = [];
  const reported = new Set();
  const rendererFile = slash(relative(rendererRoot, filename));
  const isStorageOwner = rendererFile === 'app/ui-state.ts';
  const report = (node, code, message) => {
    const key = `${node.start}:${code}`;
    if (reported.has(key)) return;
    reported.add(key);
    diagnostics.push({ filename, line: node.loc.start.line, column: node.loc.start.column + 1, code, message });
  };

  function bind(pattern, value, scope) {
    if (!pattern) return;
    if (pattern.type === 'Identifier') scope.bindings.set(pattern.name, value);
    else if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties) {
        if (property.type === 'RestElement') bind(property.argument, null, scope);
        else bind(property.value, value === null ? null : {
          type: 'MemberExpression', object: value, property: property.key, computed: property.computed
        }, scope);
      }
    } else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((element, index) => bind(element, value === null ? null : {
      type: 'MemberExpression', object: value, property: { type: 'NumericLiteral', value: index }, computed: true
    }, scope));
    else if (pattern.type === 'AssignmentPattern') bind(pattern.left, {
      type: 'ConditionalExpression', consequent: value, alternate: pattern.right
    }, scope);
    else if (pattern.type === 'RestElement') bind(pattern.argument, null, scope);
    else if (pattern.type === 'TSParameterProperty') bind(pattern.parameter, null, scope);
  }

  function visit(node, parentScope, parent) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type.startsWith('TS') && !wrappers.has(node.type) && !runtimeTypeNodes.has(node.type)) return;
    if (['FunctionDeclaration', 'ClassDeclaration', 'TSEnumDeclaration', 'TSModuleDeclaration'].includes(node.type) && node.id) {
      bind(node.id, null, parentScope);
    }
    const scope = scopes.has(node.type) || functions.has(node.type)
      ? { parent: parentScope, bindings: new Map(), variableScope: ['Program', 'TSModuleBlock'].includes(node.type) || functions.has(node.type) } : parentScope;
    scopeOf.set(node, scope);
    if (functions.has(node.type)) {
      node.params.forEach(parameter => bind(parameter, null, scope));
      if (node.id) bind(node.id, null, scope);
    }
    if (node.type === 'ClassExpression' && node.id) bind(node.id, null, scope);
    if (node.type === 'CatchClause') bind(node.param, null, scope);
    if (node.type === 'VariableDeclarator') {
      let target = scope;
      if (parent.kind === 'var') while (!target.variableScope) target = target.parent;
      bind(node.id, node.init, target);
    }
    if (node.type === 'ImportDeclaration') node.specifiers.forEach(specifier => bind(specifier.local, null, scope));
    nodes.push({ node, parent });
    for (const [key, child] of Object.entries(node)) {
      if (ignoredKeys.has(key)) continue;
      if (Array.isArray(child)) child.forEach(value => visit(value, scope, node));
      else if (child && typeof child === 'object') visit(child, scope, node);
    }
  }
  visit(ast.program, null, null);

  // TypeScript merges exported namespace members across blocks, while private
  // members stay local to their original block. Keep that intermediate scope.
  const namespaceScopes = new WeakMap();
  for (const { node, parent } of nodes) {
    if (node.type !== 'TSModuleBlock' || parent.id?.type !== 'Identifier') continue;
    const local = scopeOf.get(node);
    const outer = local.parent;
    if (!namespaceScopes.has(outer)) namespaceScopes.set(outer, new Map());
    const siblings = namespaceScopes.get(outer);
    if (!siblings.has(parent.id.name)) siblings.set(parent.id.name, {
      parent: outer, bindings: new Map(), variableScope: false
    });
    const shared = siblings.get(parent.id.name);
    local.parent = shared;
    for (const statement of node.body) {
      if (statement.type !== 'ExportNamedDeclaration' || !statement.declaration) continue;
      const declaration = statement.declaration;
      if (declaration.type === 'VariableDeclaration') {
        declaration.declarations.forEach(item => bind(item.id, item.init, shared));
      } else if (declaration.id) bind(declaration.id, null, shared);
    }
  }

  function binding(node) {
    for (let scope = scopeOf.get(node); scope; scope = scope.parent) {
      if (scope.bindings.has(node.name)) return { found: true, value: scope.bindings.get(node.name), scope };
    }
    return { found: false, value: null };
  }

  // Conservatively include every assignment: a mutable alias cannot hide an
  // access just because its declaration has no initializer.
  function assign(pattern, value) {
    if (!pattern) return;
    if (pattern.type === 'Identifier') {
      const local = binding(pattern);
      if (local.found) local.scope.bindings.set(pattern.name, {
        type: 'ConditionalExpression', consequent: local.value, alternate: value
      });
    } else if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties) {
        if (property.type === 'ObjectProperty') assign(property.value, {
          type: 'MemberExpression', object: value, property: property.key, computed: property.computed
        });
      }
    } else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((element, index) => assign(element, {
      type: 'MemberExpression', object: value, property: { type: 'NumericLiteral', value: index }, computed: true
    }));
    else if (pattern.type === 'AssignmentPattern') assign(pattern.left, {
      type: 'ConditionalExpression', consequent: value, alternate: pattern.right
    });
  }
  for (const { node } of nodes) {
    if (node.type === 'AssignmentExpression' && node.operator === '=') assign(node.left, node.right);
  }

  function strings(node, seen = new Set()) {
    if (!node || seen.has(node)) return [unknownString];
    const next = new Set(seen).add(node);
    if (wrappers.has(node.type)) return strings(node.expression, next);
    if (node.type === 'StringLiteral' || node.type === 'NumericLiteral') return [String(node.value)];
    if (node.type === 'Identifier') return strings(binding(node).value, next);
    if (node.type === 'ConditionalExpression') return [...strings(node.consequent, next), ...strings(node.alternate, next)];
    if (node.type === 'LogicalExpression') return node.operator === '&&' ? strings(node.right, next)
      : [...strings(node.left, next), ...strings(node.right, next)];
    const combine = (left, right) => left.length * right.length > 64 ? [unknownString]
      : left.flatMap(prefix => right.map(suffix => prefix + suffix));
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      return combine(strings(node.left, next), strings(node.right, next));
    }
    if (node.type === 'TemplateLiteral') {
      let result = [node.quasis[0].value.cooked ?? node.quasis[0].value.raw];
      node.expressions.forEach((expression, index) => {
        result = combine(result, strings(expression, next))
          .map(value => value + (node.quasis[index + 1].value.cooked ?? node.quasis[index + 1].value.raw));
      });
      return result;
    }
    return [unknownString];
  }

  const propertyNames = node => !node.computed && node.key?.type === 'Identifier' ? [node.key.name]
    : !node.computed && node.property?.type === 'Identifier' ? [node.property.name]
    : strings(node.key ?? node.property);

  // Follow local literal containers and their writes. This is conservative
  // intraprocedural alias tracking, not a proof about arbitrary runtime objects.
  const memberWrites = new WeakMap();
  function values(node, seen = new Set()) {
    if (!node || seen.has(node)) return [];
    const next = new Set(seen).add(node);
    if (wrappers.has(node.type)) return values(node.expression, next);
    if (node.type === 'Identifier') {
      const local = binding(node);
      return local.found ? values(local.value, next) : [node];
    }
    if (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression') {
      return [...values(node.consequent ?? node.left, next), ...values(node.alternate ?? node.right, next)];
    }
    if (['MemberExpression', 'OptionalMemberExpression'].includes(node.type)) {
      return memberValues(node.object, propertyNames(node), next).flatMap(value => values(value, next));
    }
    return [node];
  }

  function memberValues(object, names, seen) {
    const result = [];
    for (const container of values(object, seen)) {
      if (seen.has(container)) continue;
      const next = new Set(seen).add(container);
      if (container.type === 'ObjectExpression') {
        for (const property of container.properties) {
          if (property.type === 'SpreadElement') result.push(...memberValues(property.argument, names, next));
          else if (property.type === 'ObjectProperty' && propertyNames(property).some(name => names.includes(name))) result.push(property.value);
        }
      } else if (container.type === 'ArrayExpression') {
        for (const name of names) {
          if (/^(?:0|[1-9]\d*)$/u.test(name)) {
            const index = Number(name);
            // A spread changes the following indices; do not invent an offset.
            if (!container.elements.slice(0, index + 1).some(element => element?.type === 'SpreadElement')) {
              result.push(container.elements[index]);
            }
          }
        }
      }
      for (const name of names) result.push(...(memberWrites.get(container)?.get(name) ?? []));
    }
    return result;
  }

  const writes = nodes.map(({ node }) => node).filter(node => node.type === 'AssignmentExpression'
    && node.operator === '=' && node.left.type === 'MemberExpression');
  // A write can expose a nested container to another write. Iterate until every
  // reachable literal/value pair is recorded, independent of statement order.
  let added;
  do {
    added = false;
    for (const write of writes) {
      for (const container of values(write.left.object)) {
        if (!['ObjectExpression', 'ArrayExpression'].includes(container.type)) continue;
        if (!memberWrites.has(container)) memberWrites.set(container, new Map());
        const properties = memberWrites.get(container);
        for (const name of propertyNames(write.left)) {
          if (!properties.has(name)) properties.set(name, new Set());
          const assigned = properties.get(name);
          if (!assigned.has(write.right)) { assigned.add(write.right); added = true; }
        }
      }
    }
  } while (added);

  function globalName(node, name, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    const next = new Set(seen).add(node);
    if (wrappers.has(node.type)) return globalName(node.expression, name, next);
    if (node.type === 'Identifier') {
      const local = binding(node);
      return local.found ? globalName(local.value, name, next) : node.name === name;
    }
    if (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression') {
      return globalName(node.consequent ?? node.left, name, next)
        || globalName(node.alternate ?? node.right, name, next);
    }
    if (!['MemberExpression', 'OptionalMemberExpression'].includes(node.type)) return false;
    return (propertyNames(node).includes(name)
      && ['window', 'globalThis', 'self'].some(root => globalName(node.object, root, next)))
      || memberValues(node.object, propertyNames(node), next).some(value => globalName(value, name, next));
  }

  function globalObject(node) {
    return ['window', 'globalThis', 'self'].some(root => globalName(node, root));
  }

  function isReference(node, parent) {
    if (!parent) return true;
    if (['MemberExpression', 'OptionalMemberExpression'].includes(parent.type)
      && parent.property === node && !parent.computed) return false;
    if (['ObjectProperty', 'ObjectMethod', 'ClassMethod', 'ClassProperty'].includes(parent.type)
      && parent.key === node && !parent.computed && parent.value !== node) return false;
    if (['ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier', 'ExportSpecifier', 'MetaProperty'].includes(parent.type)) return false;
    if (['LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(parent.type) && parent.label === node) return false;
    return true;
  }

  function checkGlobalProperty(node, object, names) {
    if (names.some(name => ['glob', 'globEager'].includes(name))
      && values(object).some(value => value.type === 'MetaProperty'
        && value.meta.name === 'import' && value.property.name === 'meta')) {
      report(node, 'RENDERER-DYNAMIC-IMPORT', 'Use explicit imports so every runtime module can be inspected.');
    }
    if (globalObject(object)) {
      if (names.includes('localStorage') && !isStorageOwner) {
        report(node, 'RENDERER-STORAGE-OWNER', 'Access localStorage through app/ui-state.ts.');
      }
      if (names.includes('ipcRenderer')) report(node, 'RENDERER-RAW-IPC', 'Use the typed window.roc API instead of raw ipcRenderer.');
      if (names.includes('require')) report(node, 'RENDERER-REQUIRE', 'Use ESM imports; Node require is unavailable in the renderer.');
      for (const name of names.filter(name => nodeGlobals.has(name))) {
        report(node, 'RENDERER-NODE-GLOBAL', `Node global ${name} requires the preload/main boundary.`);
      }
    }
    if (names.includes('createObjectURL') && globalName(object, 'URL')) {
      report(node, 'RENDERER-PREVIEW-URL', 'Preview resources use the native preview protocol instead of Blob URLs.');
    }
  }

  function checkImport(node, value) {
    const clean = value.split(/[?#]/u)[0];
    if (clean.startsWith('node:') || isBuiltin(clean) || /^electron(?:\/|$)/u.test(clean)) {
      report(node, 'RENDERER-NATIVE-IMPORT', `Runtime import ${JSON.stringify(value)} requires the preload/main boundary.`);
      return;
    }
    const target = clean.startsWith('.') ? resolve(dirname(filename), clean)
      : clean.startsWith('/src/') ? resolve(projectRoot, clean.slice(1)) : null;
    if (!target) return;
    // Vite's plain raw/url imports produce inert strings, not runtime edges.
    // Unknown query combinations still traverse the source conservatively.
    if (/\?(?:raw|url)(?:#.*)?$/u.test(value)) return;
    if (['main', 'preload'].some(area => inside(join(projectRoot, 'src', area), target))) {
      report(node, 'RENDERER-NATIVE-IMPORT', `Runtime import ${JSON.stringify(value)} crosses into main/preload implementation.`);
    } else imports.push(target);
  }

  function checkTestId(node, value) {
    for (const name of new Set(strings(value).filter(name => legacyTestId.test(name)))) {
      report(node, 'RENDERER-LEGACY-TEST-ID', `Replace legacy test ID ${JSON.stringify(name)} with its shell area name.`);
    }
  }

  function checkSpread(node, expression, seen = new Set()) {
    if (!expression || seen.has(expression)) return;
    const next = new Set(seen).add(expression);
    if (wrappers.has(expression.type)) checkSpread(node, expression.expression, next);
    else if (expression.type === 'Identifier') checkSpread(node, binding(expression).value, next);
    else if (expression.type === 'ConditionalExpression') {
      checkSpread(node, expression.consequent, next);
      checkSpread(node, expression.alternate, next);
    } else if (expression.type === 'ObjectExpression') {
      for (const property of expression.properties) {
        if (property.type === 'SpreadElement') checkSpread(node, property.argument, next);
        else if (property.type === 'ObjectProperty' && propertyNames(property).some(name => ['data-testid', 'testId'].includes(name))) {
          checkTestId(property, property.value);
        }
      }
    }
  }

  for (const { node, parent } of nodes) {
    if (node.type === 'ImportDeclaration' && node.importKind !== 'type'
      && (node.specifiers.length === 0 || node.specifiers.some(specifier => specifier.importKind !== 'type'))) {
      checkImport(node, node.source.value);
    } else if (['ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source
      && node.exportKind !== 'type' && (node.type === 'ExportAllDeclaration'
        || node.specifiers.length === 0 || node.specifiers.some(specifier => specifier.exportKind !== 'type'))) {
      checkImport(node, node.source.value);
    } else if (node.type === 'TSImportEqualsDeclaration' && node.importKind !== 'type'
      && node.moduleReference.type === 'TSExternalModuleReference') {
      checkImport(node, node.moduleReference.expression.value);
    } else if (node.type === 'ImportExpression') {
      const values = strings(node.source);
      values.filter(value => !value.includes(unknownString)).forEach(value => checkImport(node, value));
      if (values.some(value => value.includes(unknownString))) {
        report(node, 'RENDERER-DYNAMIC-IMPORT', 'Runtime imports must use a statically inspectable module specifier.');
      }
    }

    if (node.type === 'CallExpression' && globalName(node.callee, 'require')) {
      report(node, 'RENDERER-REQUIRE', 'Use ESM imports; Node require is unavailable in the renderer.');
    }
    if (['MemberExpression', 'OptionalMemberExpression'].includes(node.type)) {
      checkGlobalProperty(node, node.object, propertyNames(node));
    }
    const destructured = node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern' ? [node.id, node.init]
      : node.type === 'AssignmentExpression' && node.left.type === 'ObjectPattern' ? [node.left, node.right] : null;
    if (destructured) {
      function checkPattern(pattern, object) {
        for (const property of pattern.properties) {
          if (property.type !== 'ObjectProperty') continue;
          checkGlobalProperty(property, object, propertyNames(property));
          if (property.value.type === 'ObjectPattern') checkPattern(property.value, {
            type: 'MemberExpression', object, property: property.key, computed: property.computed
          });
        }
      }
      checkPattern(...destructured);
    }
    if (node.type === 'Identifier' && !binding(node).found && isReference(node, parent)) {
      if (node.name === 'ipcRenderer') report(node, 'RENDERER-RAW-IPC', 'Use the typed window.roc API instead of raw ipcRenderer.');
      else if (node.name === 'require') report(node, 'RENDERER-REQUIRE', 'Use ESM imports; Node require is unavailable in the renderer.');
      else if (node.name === 'localStorage' && !isStorageOwner) report(node, 'RENDERER-STORAGE-OWNER', 'Access localStorage through app/ui-state.ts.');
      else if (nodeGlobals.has(node.name)) report(node, 'RENDERER-NODE-GLOBAL', `Node global ${node.name} requires the preload/main boundary.`);
    }
    if (node.type === 'JSXAttribute' && ['data-testid', 'testId'].includes(node.name.name)) {
      checkTestId(node, node.value);
    }
    if (node.type === 'JSXSpreadAttribute') checkSpread(node, node.argument);
  }
  return { diagnostics, imports };
}

export function auditRendererSource(source, filename = resolve('src/renderer/source.tsx'), options = {}) {
  const rendererRoot = resolve(options.rendererRoot ?? 'src/renderer');
  return inspectSource(source, resolve(filename), { rendererRoot,
    projectRoot: resolve(options.projectRoot ?? join(rendererRoot, '..', '..')) }).diagnostics;
}

async function sourceFiles(root) {
  const entries = await readdir(root, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? sourceFiles(join(root, entry.name))
    : sourceExtension.test(entry.name) && !declarationFile.test(entry.name) ? [join(root, entry.name)] : []))).flat();
}

async function resolveSource(path) {
  const extension = extname(path);
  const stem = /\.[cm]?jsx?$/u.test(extension) ? path.slice(0, -extension.length) : path;
  const candidates = [path, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].map(suffix => stem + suffix),
    ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].map(suffix => join(path, `index${suffix}`))];
  for (const candidate of candidates) {
    if (!sourceExtension.test(candidate) || declarationFile.test(candidate)) continue;
    try { if ((await stat(candidate)).isFile()) return candidate; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  return null;
}

export async function checkRendererBoundaries(rendererRoot = resolve('src/renderer')) {
  rendererRoot = resolve(rendererRoot);
  const projectRoot = resolve(rendererRoot, '..', '..');
  const queue = (await sourceFiles(rendererRoot)).sort();
  if (!queue.length) throw new Error(`No renderer source files found in ${rendererRoot}`);
  const visited = new Set();
  const diagnostics = [];
  for (const filename of queue) {
    if (visited.has(filename)) continue;
    visited.add(filename);
    try {
      const result = inspectSource(await readFile(filename, 'utf8'), filename, { rendererRoot, projectRoot });
      diagnostics.push(...result.diagnostics);
      for (const target of result.imports) {
        const imported = await resolveSource(target);
        if (imported && !visited.has(imported)) queue.push(imported);
      }
    } catch (error) {
      diagnostics.push({ filename, line: error.loc?.line ?? 1, column: (error.loc?.column ?? 0) + 1,
        code: 'RENDERER-SOURCE-UNREADABLE', message: error.message });
    }
  }
  return { diagnostics, files: visited.size };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length > 3 || process.argv[2]?.startsWith('--')) {
      throw new Error('Usage: node scripts/check-renderer-boundaries.mjs [renderer-root]');
    }
    const result = await checkRendererBoundaries(process.argv[2]);
    for (const diagnostic of result.diagnostics) {
      console.error(`${slash(relative(process.cwd(), diagnostic.filename))}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`);
    }
    if (result.diagnostics.length) process.exitCode = 1;
    else console.log(`Renderer boundaries: ${result.files} source modules passed.`);
  } catch (error) {
    console.error(`Renderer boundary check failed: ${error.message}`);
    process.exitCode = 1;
  }
}

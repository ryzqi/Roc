#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from '@babel/parser';

// Match the property-only command, including the property in the existing
// first-document startup fixture. This checks traceability, not test quality.
const roots = ['tests/unit/properties', 'tests/renderer/properties', 'tests/integration/properties'];
async function testFiles(directory) {
  const entries = await readdir(directory, {withFileTypes: true});
  const nested = await Promise.all(entries.map(entry => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? testFiles(file) : file.endsWith('.test.mjs') ? [file] : [];
  }));
  return nested.flat();
}

function propertiesIn(source, file) {
  const properties = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' &&
        ['property', 'asyncProperty'].includes(node.callee.name)) {
      const [commits, name] = node.arguments;
      assert.equal(commits?.type, 'ArrayExpression', `${file}: property needs literal commit references`);
      assert.equal(name?.type, 'StringLiteral', `${file}: property needs a literal name`);
      assert.ok(commits.elements.length > 0, `${file}: property has no bug reference`);
      const hashes = commits.elements.map(commit => {
        assert.equal(commit?.type, 'StringLiteral', `${file}: commit references must be strings`);
        assert.match(commit.value, /^[a-f\d]{7,40}$/, `${file}: invalid commit reference`);
        return commit.value;
      });
      assert.equal(new Set(hashes).size, hashes.length, `${file}: repeated commit reference`);
      properties.push({file, name: name.value, commits: hashes});
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(parse(source, {sourceType: 'module'}));
  return properties;
}

try {
  const ledger = JSON.parse(await readFile('tests/property-regressions.json', 'utf8'));
  assert.equal(ledger.schemaVersion, 1, 'unsupported property ledger schema');
  assert.match(ledger.historyHead, /^[a-f\d]{40}$/);
  const files = [...(await Promise.all(roots.map(testFiles))).flat(), 'tests/renderer/startup-ipc.test.mjs'].sort();
  const properties = (await Promise.all(files.map(async file => propertiesIn(await readFile(file, 'utf8'), file)))).flat();
  const key = ({file, name}) => JSON.stringify([file, name]);
  const discovered = new Map(properties.map(property => [key(property), property]));
  assert.equal(discovered.size, properties.length, 'duplicate property names in one source file');
  const rows = new Map(ledger.bugs.map(bug => [bug.commit, bug]));
  assert.equal(rows.size, ledger.bugs.length, 'duplicate bug rows');
  let retired = 0;
  for (const bug of ledger.bugs) {
    assert.match(bug.commit, /^[a-f\d]{7,40}$/);
    assert.ok(bug.subject?.trim() && bug.invariant?.trim(), `${bug.commit}: missing historical context`);
    assert.ok(Array.isArray(bug.properties), `${bug.commit}: missing property references`);
    assert.equal(new Set(bug.properties.map(key)).size, bug.properties.length, `${bug.commit}: repeated property`);
    if (bug.status === 'retired') {
      retired++;
      assert.equal(bug.properties.length, 0, `${bug.commit}: retired code must not claim active coverage`);
      assert.ok(bug.retiredIn && bug.notes?.trim(), `${bug.commit}: deletion evidence required`);
      continue;
    }
    assert.equal(bug.status, 'covered', `${bug.commit}: unknown coverage status`);
    assert.ok(bug.properties.length > 0, `${bug.commit}: active bug has no property`);
    for (const reference of bug.properties) {
      const property = discovered.get(key(reference));
      assert.ok(property?.commits.includes(bug.commit), `${bug.commit}: missing or mismatched property ${key(reference)}`);
    }
  }
  for (const property of properties) {
    for (const commit of property.commits) {
      const bug = rows.get(commit);
      assert.ok(bug?.status === 'covered' && bug.properties.some(reference => key(reference) === key(property)),
        `${property.file}: ${commit} is missing from the coverage ledger`);
    }
  }
  console.log(`Property coverage: ${properties.length} properties; ${rows.size - retired} active fixes mapped; ${retired} retired fixes documented.`);
} catch (error) {
  console.error(`Property coverage failed: ${error.message}`);
  process.exitCode = 1;
}

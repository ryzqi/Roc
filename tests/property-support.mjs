import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';

export {fc};

function integerEnvironment(name, fallback) {
  if (process.env[name] === undefined) return fallback;
  const value = Number(process.env[name]);
  assert.ok(Number.isSafeInteger(value), `${name} must be a safe integer`);
  if (name === 'FC_RUNS') assert.ok(value > 0, 'FC_RUNS must be positive');
  return value;
}

/** fast-check prints the seed, shrink path and smallest counterexample on failure. */
export function parameters(overrides = {}) {
  return {
    numRuns: 100,
    ...overrides,
    ...(process.env.FC_RUNS === undefined ? {} : {numRuns: integerEnvironment('FC_RUNS')}),
    ...(process.env.FC_SEED === undefined ? {} : {seed: integerEnvironment('FC_SEED')}),
    ...(process.env.FC_PATH === undefined ? {} : {path: process.env.FC_PATH})
  };
}

function register(asynchronous, commits, name, arbitraries, predicate, options = {}) {
  assert.ok(Array.isArray(commits) && commits.length > 0, 'property must cite its repaired bug');
  assert.ok(commits.every(commit => /^[a-f\d]{7,40}$/.test(commit)), 'invalid bug commit');
  assert.ok(arbitraries.length > 0, 'property must generate inputs');
  const {timeout = 120_000, ...configuration} = options;
  return test(`[${commits.join(',')}] ${name}`, {timeout}, () => fc.assert(
    (asynchronous ? fc.asyncProperty : fc.property)(...arbitraries, predicate),
    parameters(configuration)
  ));
}

export function property(commits, name, arbitraries, predicate, options) {
  return register(false, commits, name, arbitraries, predicate, options);
}

export function asyncProperty(commits, name, arbitraries, predicate, options) {
  return register(true, commits, name, arbitraries, predicate, options);
}

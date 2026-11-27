import test from 'node:test';
import assert from 'node:assert/strict';
import {restoreDraftRemoval} from '../../src/renderer/shared/draft-undo.ts';

test('undo restores the deleted row while preserving later edits and additions', () => {
  const before = [{id: 'a', name: 'Alice'}, {id: 'b', name: 'Bob'}];
  const after = [before[1]];
  const current = [{id: 'b', name: 'Robert'}, {id: 'c', name: 'Chris'}];
  assert.deepEqual(restoreDraftRemoval(current, before, after), [before[0], ...current]);
  assert.deepEqual(current, [{id: 'b', name: 'Robert'}, {id: 'c', name: 'Chris'}]);
});

test('nested removals retain unrelated field changes', () => {
  const before = {title: 'Draft', sections: [{id: 'a', evidence: ['one', 'two']}, {id: 'b', evidence: []}]};
  const after = {title: 'Draft', sections: [{id: 'a', evidence: ['two']}, {id: 'b', evidence: []}]};
  const current = {title: 'Edited', sections: [{id: 'a', evidence: ['two', 'three']}, {id: 'b', evidence: ['other']}]};
  assert.deepEqual(restoreDraftRemoval(current, before, after),
    {title: 'Edited', sections: [{id: 'a', evidence: ['one', 'two', 'three']}, {id: 'b', evidence: ['other']}]});
});

test('undo does not duplicate an entry that has already been re-added', () => {
  const before = [{id: 'a', name: 'Old'}, {id: 'b', name: 'B'}];
  const current = [{id: 'b', name: 'B'}, {id: 'a', name: 'New'}];
  assert.deepEqual(restoreDraftRemoval(current, before, [before[1]]), current);
  assert.deepEqual(restoreDraftRemoval(['b', 'a', 'c'], ['a', 'b'], ['b']), ['b', 'a', 'c']);
});

test('duplicate primitive occurrences are restored without dropping later choices', () => {
  assert.deepEqual(restoreDraftRemoval(['same', 'last', 'new'], ['same', 'same', 'last'], ['same', 'last']),
    ['same', 'same', 'last', 'new']);
  assert.deepEqual(restoreDraftRemoval(['same', 'last', 'same'], ['same', 'same', 'last'], ['same', 'last']),
    ['same', 'last', 'same']);
});

test('clear undo preserves scalar edits and does not replace a newer object field', () => {
  assert.deepEqual(restoreDraftRemoval({name: 'new', items: ['later']}, {name: 'old', items: ['removed']}, {name: '', items: []}),
    {name: 'new', items: ['removed', 'later']});
  assert.deepEqual(restoreDraftRemoval({name: 'new'}, {name: 'old'}, {}), {name: 'new'});
});

test('numeric mappings sharing a metric retain their distinct claim spans during undo', () => {
  const before = [
    {claimId: 'claim', start: 0, end: 2, metricId: 'accuracy', unit: '%'},
    {claimId: 'claim', start: 5, end: 7, metricId: 'accuracy', unit: '%'}
  ];
  const current = [{...before[1], unit: 'percent'}];
  assert.deepEqual(restoreDraftRemoval(current, before, [before[1]]), [before[0], ...current]);
  const replacement = {...before[0], metricId: 'corrected', unit: 'ratio'};
  assert.deepEqual(restoreDraftRemoval([...current, replacement], before, [before[1]]), [...current, replacement]);
});

test('figure mappings distinguish channels and scene positions sharing a metric', () => {
  const before = [
    {markName: 'bars', channel: 'x', scenePath: [0, 0], metricId: 'accuracy', unit: '%'},
    {markName: 'bars', channel: 'y', scenePath: [0, 0], metricId: 'accuracy', unit: '%'},
    {markName: 'bars', channel: 'x', scenePath: [0, 1], metricId: 'accuracy', unit: '%'}
  ];
  const after = before.slice(1), current = after.map(row => ({...row, unit: 'percent'}));
  assert.deepEqual(restoreDraftRemoval(current, before, after), [before[0], ...current]);
  const replacement = {...before[0], metricId: 'corrected'};
  assert.deepEqual(restoreDraftRemoval([...current, replacement], before, after), [...current, replacement]);
});

test('draft study identity takes precedence over a duplicated authored study label', () => {
  const before = [
    {key: 'draft-a', studyId: 'same-study', reports: [{hitId: 'report-a', sourceNote: 'First'}]},
    {key: 'draft-b', studyId: 'same-study', reports: [{hitId: 'report-b', sourceNote: 'Second'}]}
  ];
  const current = [{...before[1], reports: [{hitId: 'report-b', sourceNote: 'Edited'}]}];
  assert.deepEqual(restoreDraftRemoval(current, before, [before[1]]), [before[0], ...current]);
  const reports = before.flatMap(group => group.reports);
  assert.deepEqual(restoreDraftRemoval(current[0].reports, reports, [reports[1]]), [reports[0], ...current[0].reports]);
});

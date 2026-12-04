import assert from 'node:assert/strict';
import {before, describe, test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api;
before(async () => {
  api = await importTypeScriptModule('src/main/plugins/research/scientific-fact-wire.ts',
    {platform: 'node', external: ['zod'], tempDir: '.runtime/tmp'});
});

describe('numeric selections', () => {
  const conditions = {datasetId: null, datasetVersion: 'unknown', split: 'unknown', metricId: null,
    baselineId: null, budget: 'unknown', other: {}};
  const build = entries => {
    const cells = entries.map(({raw, header = false, declaredHeader = header, unit = null}, column) =>
      ({id: `cell-${column}`, originalId: `original-${column}`, row: 1, column, text: raw, header, declaredHeader, unit}));
    const table = {id: 'table', cells, data: {
      rows: [{index: 1, cells: cells.map(c => ({id: c.originalId, column: c.column, text: c.text, header: c.header}))}],
      columns: cells.map(c => ({index: c.column, headerCellIds: c.declaredHeader ? [c.originalId] : [], unit: c.unit}))}};
    const scope = {tableId: table.id, metricHeaders: [], linkedTextRanges: [],
      rows: [{row: 1, conditionCellIds: cells.map(c => c.id), subjects: []}]};
    const batch = {id: 'batch', blocks: [], objects: [{objectType: 'Table', objectId: table.id}]};
    const schema = api.scientificFactWireSchema({tables: [table]}, batch, [scope], {cellHandle: (_table, id) => id},
      [], {entities: [], sources: []});
    const candidate = c => ({id: 'fact', factType: 'experimental_result', subjectEntityId: null, objectEntityId: null,
      predicate: 'Original numerical candidate', value: {raw: c.text, unit: null, unitEvidence: []},
      table: {tableId: table.id, row: 1, cellId: c.id}, conditions, conditionEvidence: [],
      evidence: [{kind: 'table_cell', tableId: table.id, cellId: c.id, raw: c.text}], confidence: .5});
    return {schema, cells, candidate};
  };
  test('numerical wire excludes row labels and declared headers but retains full raw composite choices', () => {
    const accepted = ['0.623', '  1.20  ', '-.5', '−.5', '1.2e-3', '1e9999', '90%',
      '0.615 0.927', '0.817 0.915 0.667', '90 ± 1', '90 +/- 1', '1,234',
      '[0.1, 0.2]', '(0.1, 0.2)', '90 (1)', '0.1–0.2', '0.1 / 0.2', '≤ 0.05', '90†'];
    const rejected = ['movie', '20 newsgroups', 'GE-FL', 'model-123', '', 'N/A', '1.2e',
      'Accuracy 90%', 'version 2', '20 ms', '0.623 rewritten'];
    const entries = [...accepted.map(raw => ({raw})), ...rejected.map(raw => ({raw})),
      {raw: '2026', header: true}, {raw: '95%', header: true}, {raw: '20 ms', unit: 'ms'}];
    const {schema, cells, candidate} = build(entries);
    for (let i = 0; i < cells.length; i++) {
      const expected = i < accepted.length || i === cells.length - 1;
      assert.equal(schema.safeParse({facts: [candidate(cells[i])]}).success, expected, JSON.stringify(entries[i]));
    }
    const label = candidate(cells[accepted.length]);
    assert.ok(schema.safeParse({facts: [{...label, factType: 'dataset_usage', value: null, table: null}]}).success,
      'Original labels remain available as nonnumeric evidence');
    const wrongRaw = candidate(cells[0]); wrongRaw.value.raw = 'movie';
    assert.ok(!schema.safeParse({facts: [wrongRaw]}).success, 'Numeric cell cannot select a label raw');
    const wrongCell = candidate(cells[0]); wrongCell.table.cellId = cells[accepted.length].id;
    assert.ok(!schema.safeParse({facts: [wrongCell]}).success, 'Numeric raw cannot select a label value cell');
  });
  test('label-only rows cannot select experimental results and keep their evidence', () => {
    const {schema, cells, candidate} = build([{raw: 'movie'}, {raw: '20 newsgroups'}]);
    assert.ok(!schema.safeParse({facts: [candidate(cells[0])]}).success);
    assert.ok(schema.safeParse({facts: [{...candidate(cells[0]), factType: 'dataset_usage', value: null, table: null}]}).success);
  });
  test('unit suffixes retain exact scalar/composite raw with markers and reject mismatched units', () => {
    const accepted = ['20 ms', '20 ms†', '20 ms *', '20 ms†‡', '20 ± 1 ms†',
      '20 +/- 1 ms‡', '20 21 ms*', '[20, 21] ms†', '20† ms', '20† ms‡'];
    const rejected = [{raw: '20 ms†', unit: null}, {raw: '20 ms†', unit: 's'},
      {raw: '20 ms†', unit: 'MS'}, {raw: '20 MS†', unit: 'ms'},
      {raw: '20 ms label', unit: 'ms'}, {raw: '20 milliseconds†', unit: 'ms'},
      {raw: '20 ms† 21', unit: 'ms'}];
    const entries = [...accepted.map(raw => ({raw, unit: 'ms'})), ...rejected];
    const {schema, cells, candidate} = build(entries);
    for (let i = 0; i < cells.length; i++) {
      const parsed = schema.safeParse({facts: [candidate(cells[i])]});
      assert.equal(parsed.success, i < accepted.length, JSON.stringify(entries[i]));
      if (parsed.success) assert.equal(parsed.data.facts[0].value.raw, entries[i].raw);
    }
  });
  test('original header flag and declared header IDs each independently exclude numerical values', () => {
    const entries = [{raw: '2026', header: true, declaredHeader: false},
      {raw: '95%', header: false, declaredHeader: true},
      {raw: '20 ms†', header: true, declaredHeader: false, unit: 'ms'},
      {raw: '21', header: false, declaredHeader: false}];
    const {schema, cells, candidate} = build(entries);
    for (let i = 0; i < cells.length; i++) {
      const numeric = candidate(cells[i]);
      assert.equal(schema.safeParse({facts: [numeric]}).success, i === 3, JSON.stringify(entries[i]));
      assert.ok(schema.safeParse({facts: [{...numeric, factType: 'dataset_usage', value: null, table: null}]}).success,
        'Header remains original nonnumeric evidence');
    }
  });
});

describe('condition selections', () => {
  const fields = ['datasetId', 'datasetVersion', 'split', 'metricId', 'baselineId', 'budget'];
  const idFields = ['datasetId', 'metricId', 'baselineId'];
  const source = {kind: 'text_span', textId: 'text-0'};
  const base = () => ({
    id: 'fact', factType: 'method_component', subjectEntityId: null, objectEntityId: null,
    predicate: 'Original method uses the supplied configuration', value: null, table: null,
    conditions: {datasetId: null, datasetVersion: 'unknown', split: 'unknown',
      metricId: null, baselineId: null, budget: 'unknown', other: {}},
    conditionEvidence: [], evidence: [source], confidence: .5,
  });
  const quote = 'Original method uses dataset version 2 and the train split. metric baseline SGD 100 Unknown sentinel dataset.';
  const entities = [['dataset', 'Dataset', 'dataset'], ['metric', 'Metric', 'metric'],
    ['baseline', 'Baseline', 'baseline'], ['unknown', 'Dataset', 'sentinel dataset']]
    .map(([id, entityType, canonicalName]) => ({id, entityType, canonicalName}));
  const schema = () => api.scientificFactWireSchema({tables: []},
    {id: 'batch', blocks: [{blockId: 'block', start: 0, end: quote.length, text: quote}], objects: []},
    [], {cellHandle: (_table, cell) => cell}, entities.map(e => e.id), {entities,
      sources: [{quote, proposal: {kind: 'text', blockId: 'block', start: 0, end: quote.length, quote}}]});
  const item = (field, key = null) => ({field, key, evidence: [source]});
  const parsed = fact => schema().safeParse({facts: [fact]});
  const known = field => idFields.includes(field) ? field.replace('Id', '') : 'version 2';

  test('unknown strings and null IDs cannot carry fixed condition evidence', () => {
    for (const field of fields) {
      const fact = base(); fact.conditionEvidence = [item(field)];
      const result = parsed(fact);
      assert.equal(result.success, false, field);
      assert.ok(result.error.issues.some(issue =>
        issue.path.join('.') === 'facts.0.conditionEvidence.0'), field);
    }
  });
  test('each known condition needs one matching evidence entry', () => {
    for (const field of fields) {
      const fact = base(); fact.conditions[field] = known(field);
      assert.equal(parsed(fact).success, false, `${field} missing evidence`);
      fact.conditionEvidence = [item(field)];
      const result = parsed(fact);
      assert.ok(result.success, field);
      assert.deepEqual(result.data.facts[0], fact, 'Valid wire selections are never repaired or discarded');
    }
  });
  test('fixed condition evidence requires null keys and rejects duplicate entries', () => {
    const fact = base(); fact.conditions.split = 'train';
    fact.conditionEvidence = [item('split'), item('split')];
    assert.equal(parsed(fact).success, false);
    fact.conditionEvidence = [item('split', 'split')];
    assert.equal(parsed(fact).success, false);
    fact.conditionEvidence = [item('split')];
    assert.ok(parsed(fact).success);
  });
  test('other evidence needs an existing nonnull key and known value', () => {
    const fact = base();
    for (const evidence of [item('other'), item('other', 'missing')]) {
      fact.conditionEvidence = [evidence];
      assert.equal(parsed(fact).success, false);
    }
    fact.conditions.other = {optimizer: 'unknown'}; fact.conditionEvidence = [item('other', 'optimizer')];
    assert.equal(parsed(fact).success, false);
    fact.conditionEvidence = [];
    assert.equal(parsed(fact).success, false, 'Unknown other values must be omitted');
    fact.conditions.other = {optimizer: 'SGD'};
    assert.equal(parsed(fact).success, false, 'A known other key needs its evidence');
    fact.conditionEvidence = [item('other', 'optimizer')];
    assert.ok(parsed(fact).success);
    fact.conditionEvidence.push(item('other', 'optimizer'));
    assert.equal(parsed(fact).success, false);
  });
  test('all known fields and distinct other keys retain their exact original selections', () => {
    const fact = base();
    for (const field of fields) {
      fact.conditions[field] = known(field); fact.conditionEvidence.push(item(field));
    }
    fact.conditions.other = {optimizer: 'SGD', iterations: '100'};
    fact.conditionEvidence.push(item('other', 'optimizer'), item('other', 'iterations'));
    const result = parsed(fact);
    assert.ok(result.success);
    assert.deepEqual(result.data.facts[0], fact);
    assert.ok(parsed(base()).success, 'All unknown/null conditions without evidence remain valid');
  });
  test('raw sentinel handling remains exact while unsupported known strings fail at the wire boundary', () => {
    const fact = base();
    fact.conditions.datasetId = 'unknown';
    assert.ok(parsed(fact).success, 'Supplied ID literal retains the existing raw coverage exemption');
    fact.conditions.split = 'Unknown'; fact.conditionEvidence = [item('split')];
    assert.ok(parsed(fact).success, 'Only exact lowercase unknown is the string sentinel');
    fact.conditions.split = 'not present in source';
    assert.equal(parsed(fact).success, false, 'Known conditions must be mentioned by selected original evidence');
    fact.conditionEvidence = [];
    assert.equal(parsed(fact).success, false);
  });
  test('JSON own keys discarded by record parsing fail before the original selections can be lost', () => {
    for (const value of ['SGD', 'unknown']) {
      for (const evidence of [[], [item('other', '__proto__')]]) {
        const fact = base();
        fact.conditions.other = JSON.parse(`{"__proto__":${JSON.stringify(value)}}`);
        fact.conditionEvidence = evidence;
        const before = JSON.stringify(fact), result = parsed(fact);
        assert.equal(result.success, false, `Reject unrepresentable own key with ${value}`);
        assert.ok(result.error.issues.some(issue =>
          issue.path.join('.') === 'facts.0.conditions.other.__proto__'));
        assert.equal(JSON.stringify(fact), before, 'Incoming JSON selection must not be repaired');
        assert.ok(Object.hasOwn(fact.conditions.other, '__proto__'));
      }
    }
    const fact = base();
    fact.conditions.other = JSON.parse('{"constructor":"SGD","prototype":"100"}');
    fact.conditionEvidence = [item('other', 'constructor'), item('other', 'prototype')];
    const result = parsed(fact);
    assert.ok(result.success);
    assert.deepEqual(result.data.facts[0], fact, 'Other representable own keys retain their exact values');
  });
});

describe('entity selections', () => {
  const supplied = ['method', 'dataset', 'metric', 'baseline', 'equation-entity', 'other-row'];
  const fields = ['subjectEntityId', 'objectEntityId', 'datasetId', 'metricId', 'baselineId'];
  const build = (ids = supplied) => {
    const table = {id: 'table', cells: [{id: 'cell', originalId: 'original', row: 1, column: 0, text: '90'}],
      data: {rows: [{index: 1, cells: [{id: 'original', column: 0, text: '90', header: false}]}],
        columns: [{index: 0, headerCellIds: [], unit: null}]}};
    const batch = {id: 'batch', blocks: [], objects: [{objectType: 'Table', objectId: 'table'},
      {objectType: 'Equation', objectId: 'equation:original'}]};
    const scopes = [{tableId: 'table', metricHeaders: [], linkedTextRanges: [],
      rows: [{row: 1, conditionCellIds: ['cell'], subjects: [
        ...(ids.includes('method') ? [{entityId: 'method', cellIds: ['cell']}] : []),
        {entityId: 'orphan-row-subject', cellIds: ['cell']}
      ]}]}];
    const entityTypes = {method: 'Method', dataset: 'Dataset', metric: 'Metric', baseline: 'Baseline',
      'equation-entity': 'Equation', 'other-row': 'Method'};
    const schema = api.scientificFactWireSchema({tables: [table]}, batch, scopes, {cellHandle: (_table, id) => id},
      ids, {entities: ids.map(id => ({id, entityType: entityTypes[id], canonicalName: '90'})),
        sources: [{quote: '90', proposal: {kind: 'table_cell', tableId: 'table', cellId: 'cell', raw: '90'}}]});
    const fact = {id: 'fact', factType: 'experimental_result', subjectEntityId: null, objectEntityId: null,
      predicate: 'Original proposal', value: {raw: '90', unit: null, unitEvidence: []},
      table: {tableId: 'table', cellId: 'cell', row: 1},
      conditions: {datasetId: null, metricId: null, baselineId: null, datasetVersion: 'unknown',
        split: 'unknown', budget: 'unknown', other: {}}, conditionEvidence: [],
      evidence: [{kind: 'table_cell', tableId: 'table', cellId: 'cell', raw: '90'}], confidence: .5};
    return {schema, fact, nonnumeric: {...fact, factType: 'method_component', value: null, table: null}};
  };
  const set = (fact, field, value) => ['subjectEntityId', 'objectEntityId'].includes(field) ?
    {...fact, [field]: value} : {...fact, conditions: {...fact.conditions, [field]: value},
      conditionEvidence: value === null ? [] : [{field, key: null, evidence: fact.evidence}]};
  test('all five Entity reference fields reject foreign IDs in numeric and nonnumeric branches', () => {
    const {schema, fact, nonnumeric} = build();
    for (const candidate of [fact, nonnumeric]) for (const field of fields) {
      assert.ok(!schema.safeParse({facts: [set(candidate, field, 'foreign-entity')]}).success,
        `${candidate.factType}.${field} must select a supplied Entity ID`);
    }
  });
  test('typed condition IDs and nulls remain available while numerical subjects keep stricter own-row permissions', () => {
    const {schema, fact, nonnumeric} = build();
    for (const candidate of [fact, nonnumeric]) for (const field of fields) {
      const allowed = field === 'datasetId' ? ['dataset'] : field === 'metricId' ? ['metric'] :
        field === 'baselineId' ? ['baseline'] : candidate === fact && field === 'subjectEntityId' ? ['method'] : supplied;
      for (const id of [null, ...allowed]) assert.ok(schema.safeParse({facts: [set(candidate, field, id)]}).success,
        `${candidate.factType}.${field} retains ${id}`);
    }
    assert.ok(!schema.safeParse({facts: [set(fact, 'subjectEntityId', 'other-row')]}).success);
    assert.ok(!schema.safeParse({facts: [set(fact, 'subjectEntityId', 'orphan-row-subject')]}).success,
      'Row permissions cannot authorize an ID absent from the supplied Entity domain');
    assert.ok(!schema.safeParse({facts: [fact, fact]}).success, 'Original unique proposal IDs refinement retained');
    assert.ok(!schema.safeParse({facts: [{...nonnumeric, conditions: {...nonnumeric.conditions, unsupported: true}}]}).success);
  });
  test('empty supplied Entity domain allows nulls and rejects all nonnull Entity references', () => {
    const {schema, fact, nonnumeric} = build([]);
    for (const candidate of [fact, nonnumeric]) {
      assert.ok(schema.safeParse({facts: [candidate]}).success);
      for (const field of fields) assert.ok(!schema.safeParse({facts: [set(candidate, field, 'method')]}).success, field);
    }
  });
  test('original Equation object remains evidence but cannot replace a supplied Entity reference', () => {
    const {schema, nonnumeric} = build();
    const source = {kind: 'object', objectType: 'Equation', objectId: 'equation:original'};
    const proposal = {...nonnumeric, evidence: [source]};
    assert.ok(schema.safeParse({facts: [proposal]}).success);
    assert.ok(schema.safeParse({facts: [set(proposal, 'objectEntityId', 'equation-entity')]}).success);
    assert.ok(!schema.safeParse({facts: [set(proposal, 'objectEntityId', 'equation:original')]}).success);
  });
});

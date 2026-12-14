import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as model from '../shared/model.mjs';

const { defaultConfig, example, headers, normalize, validate } = model;

test('one mixture observation is valid, but empty tables and missing fields still fail', () => {
  const input = structuredClone(example);
  const mixture = input.tables.mixture;
  mixture.splice(2);
  assert.deepEqual(validate(input), []);
  assert.deepEqual(normalize(input).tables.mixture, mixture);

  mixture[1].pop();
  assert.match(validate(input)[0].message, /d15N 为必填/);
  mixture[0].pop();
  assert.match(validate(input)[0].message, /字段必须为 d15N/);
  for (const length of [1, 0]) {
    mixture.length = length;
    assert.match(validate(input)[0].message, /至少需要一行数据/);
  }
});

test('validation identifies the config input behind each error', () => {
  for (const input of [null, false, [], { ...example, isotopes: [] }, { ...example, isotopes: ['d15N', 'd15N'] }]) {
    const [error] = validate(input);
    assert.deepEqual([error.sheet, error.row, error.column, error.field], ['config', 1, 1, 'isotopes']);
  }
  assert.match(validate([])[0].message, /JSON/);

  for (const [field, value] of Object.entries({ iterations: 99, burn: -1, thin: 2.5, chains: 5, seed: 2147483648 })) {
    const [error] = validate({ ...example, config: { ...defaultConfig, [field]: value } });
    assert.deepEqual([error.sheet, error.row, error.column, error.field], ['config', 1, 1, field]);
    assert.match(error.message, /整数/);
  }
  for (const [patch, field, message] of [
    [{ burn: 2999 }, 'burn', /一半/],
    [{ burn: 6000 }, 'burn', /至少保留10次/],
    [{ burn: 5971 }, 'iterations', /至少保留10次/],
  ]) {
    const [error] = validate({ ...example, config: { ...defaultConfig, ...patch } });
    assert.equal(error.field, field);
    assert.match(error.message, message);
  }

  const badTable = structuredClone(example);
  badTable.tables.sources[1][2] = 0;
  assert.deepEqual(validate(badTable), [{ sheet: 'sources', row: 2, column: 3, message: '来源标准差必须 > 0。' }]);
});

test('MCMC summary reports retained draws and aligns invalid reasons with validation', () => {
  const summary = model.computeMcmcSummary;
  assert.deepEqual(summary(defaultConfig), {
    valid: true, retainedPerChain: 1000, totalRetained: 3000, effectiveBurn: 3000, shortChain: false, reason: null,
  });
  assert.deepEqual(summary({ iterations: '101', burn: '51', thin: '5', chains: '4', seed: '1' }), {
    valid: true, retainedPerChain: 10, totalRetained: 40, effectiveBurn: 51, shortChain: true, reason: null,
  });
  for (const [patch, effectiveBurn] of [
    [{ iterations: 101, burn: 50 }, 51], [{ burn: 6000 }, 6000], [{ burn: 5971 }, 5971],
    [{ iterations: 6000.5 }, null], [{ burn: '' }, null], [{ thin: 'bad' }, 3000], [{ chains: 1 }, 3000], [{ seed: 0 }, 3000],
  ]) {
    const config = { ...defaultConfig, ...patch };
    assert.deepEqual(summary(config), {
      valid: false, retainedPerChain: null, totalRetained: null, effectiveBurn, shortChain: false,
      reason: validate({ ...example, config })[0].message,
    });
  }
});

test('one to four isotopes validate and normalize to the exact table widths', () => {
  const names = ['d15N', 'd18O', 'd13C', 'd2H'];
  for (let count = 1; count <= names.length; count++) {
    const isotopes = names.slice(0, count);
    const columns = headers(isotopes);
    assert.equal(columns.mixture.length, 1 + count);
    assert.equal(columns.sources.length, 2 + 2 * count);
    assert.equal(columns.discrimination.length, 1 + 2 * count);
    const tables = {
      mixture: [columns.mixture, ['M01', ...isotopes.map(() => '1.5'), null], ['M02', ...isotopes.map(() => '-2')]],
      sources: [columns.sources, ...['A', 'B'].map(label => [label, ...isotopes.flatMap(() => ['3', '0.25']), '20'])],
      discrimination: [columns.discrimination, ...['A', 'B'].map(label => [label, ...isotopes.flatMap(() => ['0', '0'])])],
    };
    const input = { isotopes, tables, config: { ...defaultConfig, extra: 1 } };
    assert.deepEqual(validate(input), []);
    const snapshot = normalize(input);
    assert.deepEqual(snapshot.isotopes, isotopes);
    assert.notEqual(snapshot.isotopes, isotopes);
    assert.deepEqual(snapshot.config, defaultConfig);
    assert.deepEqual(snapshot.tables.mixture[1], ['M01', ...Array(count).fill(1.5)]);
    assert.deepEqual(snapshot.tables.sources[1], ['A', ...isotopes.flatMap(() => [3, 0.25]), 20]);
    assert.deepEqual(snapshot.tables.discrimination[1], ['A', ...Array(2 * count).fill(0)]);
    assert.equal(input.tables.mixture[1].at(-1), null);
  }
  assert.equal(validate({ ...example, isotopes: [...names, 'd17O'] })[0].field, 'isotopes');
});

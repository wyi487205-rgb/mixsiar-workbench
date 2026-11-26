import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { nitrateDemo, nitrateFieldDraft } from '../shared/builtins.mjs';
import { importTables, parseCsv, toCsv } from '../shared/data-files.mjs';
import { defaultConfig, example, hasSyntheticLabels, normalize, validate } from '../shared/model.mjs';

test('parseCsv preserves cell positions, escapes, and line endings inside quoted fields', () => {
  assert.deepEqual(parseCsv('\uFEFFSample,d15N,Notes\r\n"M,01",7.2,"a ""quote""\r\nand a line"\nM02,,\rM03,8,""'), [
    ['Sample', 'd15N', 'Notes'], ['M,01', '7.2', 'a "quote"\r\nand a line'], ['M02', '', ''], ['M03', '8', ''],
  ]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('""\r\n'), [['']]);
});

test('parseCsv reports the logical row and malformed quote type', () => {
  assert.throws(() => parseCsv('a,b\nM"01,4'), /第 2 行引号位置错误/);
  assert.throws(() => parseCsv('a,b\n"M01"x,4'), /第 2 行闭合引号后有多余内容/);
  assert.throws(() => parseCsv('a,b\n"M01,4'), /第 2 行引号未闭合/);
});

test('toCsv emits UTF-8 BOM, CRLF rows, and correctly escaped text', () => {
  const csv = toCsv([['Sample', 'Notes'], ['样本,1', 'a "quote"'], [null, 7.2]]);
  assert.equal(csv, '\uFEFF"Sample","Notes"\r\n"样本,1","a ""quote"""\r\n"","7.2"\r\n');
  assert.deepEqual(parseCsv(csv), [['Sample', 'Notes'], ['样本,1', 'a "quote"'], ['', '7.2']]);
});

test('importTables derives isotopes from the mixture and feeds the model validator', () => {
  const files = Object.fromEntries(Object.entries(example.tables).map(([sheet, table]) => [sheet, toCsv(table)]));
  const imported = importTables(files, defaultConfig);
  assert.deepEqual(imported.isotopes, ['d13C', 'd15N']);
  assert.deepEqual(imported.config, defaultConfig);
  assert.notEqual(imported.config, defaultConfig);
  assert.deepEqual(validate(imported), []);
  assert.deepEqual(normalize(imported), example);
  assert.throws(() => importTables({ ...files, sources: undefined }, defaultConfig), /三个 CSV 文件/);
  assert.throws(() => importTables({ ...files, discrimination: '"' }, defaultConfig), /引号未闭合/);
  assert.deepEqual(importTables({ ...files, mixture: '' }, defaultConfig).isotopes, []);
});

test('nitrate teaching and field inputs match the published A2 CSVs', async () => {
  const assets = new URL('../outputs/longgang-nitrate-isotopes/', import.meta.url);
  const readAsset = (name) => readFile(new URL(name, assets), 'utf8');
  const [mixture, sources, discrimination] = await Promise.all([
    readAsset('mixture_nitrate_PRD_A2_demo.csv'),
    readAsset('sources_A2_prd_southchina.csv'),
    readAsset('discrimination_baseline_zero.csv'),
  ]);
  const inputs = importTables({ mixture, sources, discrimination }, defaultConfig);
  assert.deepEqual(nitrateDemo, inputs);
  assert.deepEqual(validate(inputs), []);
  assert.equal(hasSyntheticLabels(inputs.tables), true);
  assert.equal(hasSyntheticLabels({ ...inputs.tables, mixture: [['Sample', 'd15N', 'd18O'], ['DEMO_LG_field', 6, 8]] }), false);
  assert.equal(hasSyntheticLabels({ ...nitrateFieldDraft.tables, sources: [['Source'], ['SYNTHETIC_Legacy']] }), true);
  assert.deepEqual(nitrateFieldDraft.tables, { ...inputs.tables, mixture: [inputs.tables.mixture[0]] });
  assert.deepEqual(validate(nitrateFieldDraft), [{ sheet: 'mixture', row: 2, column: 1, message: '至少需要一行数据。' }]);
});

export const sheetNames = { mixture: '混合样本', sources: '来源端元', discrimination: '分馏校正' };
export const defaultConfig = { iterations: 6000, burn: 3000, thin: 3, chains: 3, seed: 20261116 };
// 人工教学数据，只用于验证软件流程，不是野外测量或模型输出。
export const example = {
  isotopes: ['d13C', 'd15N'],
  tables: {
    mixture: [
      ['Sample', 'd13C', 'd15N'],
      ['M01', -22.1, 7.2], ['M02', -21.5, 7.8], ['M03', -22.7, 6.9],
      ['M04', -21.8, 7.5], ['M05', -22.4, 7.1], ['M06', -21.9, 7.7],
      ['M07', -22.3, 7.4], ['M08', -21.7, 7.0],
    ],
    sources: [
      ['Source', 'Meand13C', 'SDd13C', 'Meand15N', 'SDd15N', 'n'],
      ['Terrestrial', -28, 1.0, 3, 0.6, 20],
      ['Algae', -20, 0.8, 6, 0.7, 20],
      ['Marine', -16, 1.0, 12, 0.8, 20],
    ],
    discrimination: [
      ['Source', 'Meand13C', 'SDd13C', 'Meand15N', 'SDd15N'],
      ['Terrestrial', 0, 0, 0, 0], ['Algae', 0, 0, 0, 0], ['Marine', 0, 0, 0, 0],
    ],
  },
  config: { ...defaultConfig },
};

export function headers(isotopes) {
  const moments = isotopes.flatMap((iso) => [`Mean${iso}`, `SD${iso}`]);
  return { mixture: ['Sample', ...isotopes], sources: ['Source', ...moments, 'n'], discrimination: ['Source', ...moments] };
}

export function hasSyntheticLabels(tables) {
  return Object.keys(sheetNames).some((sheet) =>
    tables[sheet].slice(1).some((row) => /^(?:SYNTHETIC_|DEMO_LG\d+)/i.test(row[0])));
}

const blank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
const numeric = (v) => typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()) && Number.isFinite(Number(v));
const mcmcRanges = [['iterations', 100, 300000], ['burn', 0, 299999], ['thin', 1, 1000], ['chains', 2, 4], ['seed', 1, 2147483647]];
const retainedDraws = ({ iterations, burn, thin }) => Math.floor((iterations - burn) / thin);
const halfIterations = (iterations) => Math.ceil(iterations / 2);

function* mcmcIssues(config) {
  for (const [key, min, max] of mcmcRanges) {
    if (!Number.isInteger(config?.[key]) || config[key] < min || config[key] > max) {
      yield [key, `${key} 必须是 ${min}–${max} 的整数。`];
    }
  }
  if (config && (config.burn >= config.iterations || retainedDraws(config) < 10)) {
    yield [config.burn >= config.iterations ? 'burn' : 'iterations', '迭代数必须大于预热数，且每链至少保留10次抽样。'];
  }
  if (config && config.burn < halfIterations(config.iterations)) {
    yield ['burn', 'burn 至少为 iterations 的一半，以符合 R2jags 的实际预热行为。'];
  }
}

export function computeMcmcSummary(config) {
  const values = Object.fromEntries(mcmcRanges.map(([key]) => {
    const value = config?.[key];
    return [key, numeric(value) ? Number(value) : null];
  }));
  const reason = mcmcIssues(values).next().value?.[1] ?? null;
  const valid = reason === null;
  const retainedPerChain = valid ? retainedDraws(values) : null;
  const { iterations, burn, chains } = values;
  return {
    valid, retainedPerChain, totalRetained: valid ? retainedPerChain * chains : null,
    effectiveBurn: Number.isInteger(iterations) && Number.isInteger(burn) ? Math.max(burn, halfIterations(iterations)) : null,
    shortChain: valid && retainedPerChain < 1000, reason,
  };
}

/** 坐标为工作表中的一基行/列；第1行始终是字段名。前后端共用。 */
export function validate(input) {
  const errors = [];
  const add = (sheet, row, column, message) => errors.push({ sheet, row, column, message });
  const addConfig = (field, message) => errors.push({ sheet: 'config', row: 1, column: 1, message, field });
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    addConfig('isotopes', '提交内容必须是 JSON 对象。');
    return errors;
  }
  const { isotopes, tables, config } = input;
  if (!Array.isArray(isotopes) || isotopes.length < 1 || isotopes.length > 4 ||
      isotopes.some((s) => typeof s !== 'string' || !/^d[A-Za-z0-9]+$/.test(s)) || new Set(isotopes).size !== isotopes.length) {
    addConfig('isotopes', '同位素须为1–4个不同的 d 开头英文字母/数字字段，例如 d13C、d15N。');
    return errors;
  }
  const expected = headers(isotopes);
  const labels = {};
  for (const sheet of Object.keys(sheetNames)) {
    const table = tables?.[sheet];
    const cols = expected[sheet];
    const limit = sheet === 'mixture' ? 2000 : 20;
    if (!Array.isArray(table) || table.length < 2) { add(sheet, 2, 1, '至少需要一行数据。'); continue; }
    if (table.length > limit + 1) { add(sheet, limit + 2, 1, `最多支持 ${limit} 行数据。`); continue; }
    if (!Array.isArray(table[0])) { add(sheet, 1, 1, '缺少字段标题行。'); continue; }
    const headerWidth = Math.max(table[0].length, cols.length);
    for (let c = 0; c < headerWidth; c++) {
      if (table[0][c] !== cols[c]) add(sheet, 1, c + 1, `字段必须为 ${cols[c] ?? '（此处不应有额外列）'}；请核对同位素、大小写和顺序。`);
    }
    if (sheet === 'mixture' && table.length < 3) add(sheet, 2, 1, '残差+过程误差基础模型至少需要2个独立混合样本。');
    if (sheet === 'sources' && table.length < 3) add(sheet, 2, 1, '至少需要2个不同来源。');
    const seen = new Set();
    labels[sheet] = [];
    for (let r = 1; r < table.length; r++) {
      const row = table[r];
      if (!Array.isArray(row)) { add(sheet, r + 1, 1, '无效数据行。'); continue; }
      const label = row[0];
      if (typeof label !== 'string' || !label.trim()) add(sheet, r + 1, 1, '样本/来源名称必填，须为文本。');
      else {
        if (label !== label.trim() || label.length > 80 || /[\r\n\x00-\x1f]/.test(label)) add(sheet, r + 1, 1, '名称不能有首尾空格、控制字符，最多80字符。');
        if (seen.has(label)) add(sheet, r + 1, 1, '名称重复。');
        seen.add(label);
        labels[sheet].push(label);
      }
      if (row.length > cols.length && row.slice(cols.length).some((v) => !blank(v))) add(sheet, r + 1, cols.length + 1, '存在未定义的数据列。');
      for (let c = 1; c < cols.length; c++) {
        const value = row[c];
        if (blank(value)) { add(sheet, r + 1, c + 1, `${cols[c]} 为必填数值。`); continue; }
        if (!numeric(value)) { add(sheet, r + 1, c + 1, `${cols[c]} 必须是有限数值，不能填写公式、单位或文字。`); continue; }
        const n = Number(value);
        if (cols[c].startsWith('SD') && (n < 0 || (sheet === 'sources' && n === 0))) add(sheet, r + 1, c + 1, sheet === 'sources' ? '来源标准差必须 > 0。' : '分馏标准差必须 ≥ 0。');
        if (cols[c] === 'n' && (!Number.isInteger(n) || n < 2 || n > 1000000)) add(sheet, r + 1, c + 1, '来源样本量 n 必须是2–1000000的整数。');
      }
    }
  }
  const sources = labels.sources ?? [];
  const discr = labels.discrimination ?? [];
  if (sources.length !== discr.length) add('discrimination', 2, 1, '分馏校正的来源数量必须与来源端元一致。');
  for (const [i, name] of discr.entries()) if (!sources.includes(name)) add('discrimination', i + 2, 1, `来源“${name}”未出现在来源端元表中。`);
  for (const name of sources) if (!discr.includes(name)) add('discrimination', 2, 1, `缺少来源“${name}”的分馏校正。`);
  for (const [field, message] of mcmcIssues(config)) addConfig(field, message);
  return errors.slice(0, 100);
}

export function normalize(input) {
  const tables = Object.fromEntries(Object.entries(headers(input.isotopes)).map(([sheet, cols]) => [sheet,
    [cols, ...input.tables[sheet].slice(1).map((row) => cols.map((_, c) => c === 0 ? row[c] : Number(row[c])))],
  ]));
  return { isotopes: [...input.isotopes], tables, config: Object.fromEntries(Object.keys(defaultConfig).map((k) => [k, input.config[k]])) };
}

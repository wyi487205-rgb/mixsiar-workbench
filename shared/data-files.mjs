// Strict CSV reader: retain row/column positions for the existing model validator.
export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const rows = []; let row = [], cell = '', quoted = false, closed = false;
  const pushCell = () => { row.push(cell); cell = ''; closed = false; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; } }
      else cell += ch;
    } else if (ch === '"') {
      if (cell || closed) throw new Error(`CSV 第 ${rows.length + 1} 行引号位置错误。请用 UTF-8 CSV 重新保存。`);
      quoted = true;
    } else if (ch === ',') pushCell();
    else if (ch === '\r' || ch === '\n') {
      pushCell(); rows.push(row); row = [];
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else {
      if (closed) throw new Error(`CSV 第 ${rows.length + 1} 行闭合引号后有多余内容。`);
      cell += ch;
    }
  }
  if (quoted) throw new Error(`CSV 第 ${rows.length + 1} 行引号未闭合。`);
  if (cell || closed || row.length) { pushCell(); rows.push(row); }
  return rows;
}
export function importTables(files, config) {
  const tables = Object.fromEntries(['mixture', 'sources', 'discrimination'].map(key => {
    if (typeof files[key] !== 'string') throw new Error('请选择混合样本、来源端元、分馏校正三个 CSV 文件。');
    return [key, parseCsv(files[key])];
  }));
  return { isotopes: tables.mixture[0]?.slice(1) ?? [], tables, config: { ...config } };
}
export const toCsv = table => '\uFEFF' + table.map(row => row.map(v => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';

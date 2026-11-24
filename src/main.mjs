import { createUniver, LocaleType, zhCN, UniverSheetsCorePreset } from './univer-sheets.js';
import { sheetNames, defaultConfig, example, validate } from '../shared/model.mjs';
import { importTables, toCsv } from '../shared/data-files.mjs';
import { nitrateDemo, nitrateFieldDraft, renderLonggangDialog } from './longgang-demo.mjs';

const byId = (id) => document.getElementById(id);
const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const statusLabels = { queued: '等待运行', running: '正在采样', succeeded: '运行成功', failed: '运行失败' };
const configLabels = { iterations: '每链迭代数', burn: '预热 / burn-in', thin: '抽稀间隔', chains: '链数', seed: '随机种子' };
const configKeys = Object.keys(defaultConfig);
const normalConfig = { ...defaultConfig, iterations: 100000, burn: 50000, thin: 50 };
const datasetTitles = {
  carbon: '碳氮双同位素 · 教学示例',
  nitrate: '硝酸盐双同位素 · 教学示例',
  field: '硝酸盐双同位素 · 实测填写',
  imported: '导入数据',
};
const builtinExamples = { carbon: example, nitrate: nitrateDemo };
const draftStorageKey = 'mixsiar:workbench-draft';

let draftState = { updatedAt: 0, selected: 'carbon', drafts: {} };
let switchingDataset = false;
let pollToken = 0;
let savedInputSnapshot;
let activeView = 'input';
let activeJob;
let renderedResultJobId = '';
let submitting = false;
let pollTimer = 0;
let idempotencyKey;
let lastSubmittedPayload = '';

const icons = {
  arrow: '<path d="M4 8h8M9 4l4 4-4 4"/>',
  refresh: '<path d="M13 6a5 5 0 1 0 .2 4M13 2v4H9"/>',
  chevron: '<path d="m6 3 5 5-5 5"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7v4M8 4.5v.5"/>',
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;

byId('app').innerHTML = `
  <a class="skip-link" href="#main-content">跳到工作区</a>
  <header class="topbar">
    <a class="brand" href="/" aria-label="MixSIAR 工作台首页"><span class="brand-mark">δ</span><span>MixSIAR <span class="brand-sub">WORKBENCH</span></span></a>
    <span class="local-tag"><span class="dot"></span> 本地研究工作台</span>
    <button id="setup-button" class="button secondary" hidden>安装 / 检查环境</button>
    <a class="source-link" href="https://github.com/dream-num/univer/tree/v1.5.0" target="_blank" rel="noreferrer">Univer 1.5.0 开源版 ↗</a>
  </header>
  <main id="main-content" tabindex="-1">
    <section class="intro">
      <div><h1>从同位素数据，到来源贡献。</h1><p class="subtitle">在表格中准备数据，使用 R + JAGS 真实采样，保留每一次分析的参数与结果。</p></div>
      <div class="workflow" role="group" aria-label="分析流程"><span><b>01</b> 准备数据</span>${icon('chevron')}<span><b>02</b> 运行模型</span>${icon('chevron')}<span><b>03</b> 检查结果</span></div>
    </section>
    <div class="workspace" inert>
      <section class="data-panel panel">
        <div class="panel-head"><div class="view-tabs" role="tablist" aria-label="工作台视图"><button id="input-tab" role="tab" aria-selected="true" aria-controls="workbook-panel" tabindex="0">输入数据</button><button id="result-tab" role="tab" aria-selected="false" aria-controls="workbook-panel" tabindex="-1" disabled>模型结果 <span>只读</span></button></div><span id="sheet-badge" class="subtle">3 个工作表 · 可编辑</span></div>
        <div id="workbook-panel" role="tabpanel" aria-labelledby="input-tab" tabindex="0">
        <div id="input-tools" class="sheet-tools"><div><label class="small-label" for="dataset">教学示例 / 当前数据</label><select id="dataset" class="dataset-select">${['carbon', 'nitrate', 'field', 'imported'].map((k) => `<option value="${k}">${datasetTitles[k]}</option>`).join('')}</select><span class="sample-badge">仅验证流程</span></div><div class="button-group"><button id="longgang-demo-button" class="button quiet" aria-haspopup="dialog">硝酸盐资料</button><button id="example-button" class="button quiet">重载示例</button><button id="validate-button" class="button secondary">检查数据</button></div></div>
        <div id="result-tools" class="sheet-tools" hidden><div><strong id="result-dataset">来源贡献与收敛诊断</strong><span class="subtle">全局模型 · 比例 0–1</span></div><div class="button-group"><a id="input-download" class="button quiet" download>本次输入 JSON ↓</a><button id="download-button" class="button secondary">结果 JSON ↓</button></div></div>
        <div id="input-note" class="input-note"><span class="info-icon">${icon('info')}</span><p>双击单元格编辑，按 Enter 确认，可粘贴制表符数据。底部可切换三张工作表。<b id="field-notice"></b></p></div>
        <details id="import-panel" class="data-import"><summary>导入自有数据与下载模板</summary>
          <p>先下载并替换模板数据。支持 UTF-8 CSV 三表或整套 JSON；不支持直接读取 .xlsx。所有数据列必填，数值不带单位、不填公式或 NA；δ值为‰，标准差同单位，n为整数。字段说明见下方填写规则。</p>
          <div class="template-actions"><button class="button secondary" data-template="mixture">混合样本 CSV</button><button class="button secondary" data-template="sources">来源端元 CSV</button><button class="button secondary" data-template="discrimination">分馏校正 CSV</button><button class="button secondary" data-template="json">整套 JSON 模板</button></div>
          <div class="import-files">${Object.entries(sheetNames).map(([k, label]) => `<label>${label} CSV<input type="file" id="file-${k}" accept=".csv,text/csv" /></label>`).join('')}</div>
          <button id="import-csv" class="button secondary">导入三张 CSV</button>
          <label class="json-import">或选择整套 JSON<input type="file" id="file-json" accept=".json,application/json" /></label>
          <p id="import-status" role="status" aria-live="polite">导入前会检查三表和来源是否一致；未通过时保留当前数据。每套数据最多2MB。</p>
        </details>
        <div id="result-note" class="result-note" hidden></div>
        <div id="issues" class="issues" role="status" aria-live="polite" hidden></div>
        <div id="sheet-container" role="region" aria-label="Univer 在线表格"></div>
        <div class="sheet-foot"><span><span class="dot"></span> <span id="table-state">直接编辑 · 先检查，再运行</span></span><span id="draft-status" role="status">正在读取草稿…</span></div>
        </div>
      </section>
      <aside class="sidebar">
        <section class="panel settings"><div class="section-title"><h2>模型配置</h2><span class="tag">基础模型</span></div>
          <label class="field isotope-field">同位素字段名 <input id="isotopes" value="d13C, d15N" spellcheck="false" autocomplete="off" aria-describedby="isotope-help" /><small id="isotope-help">逗号分隔；须与三张表一致。δ 值单位为 ‰，同一同位素采用一致参考标度。</small></label>
          <label class="field">采样方案<select id="preset"><option value="short">流程验证 · 6,000 次 / 链</option><option value="normal">常规起点 · 100,000 次 / 链</option><option value="custom">自定义参数</option></select></label>
          <div class="config-grid">${Object.entries(configLabels).map(([k, label]) => `<label class="field${k === 'seed' ? ' wide' : ''}">${label}<input type="number" id="${k}" value="${defaultConfig[k]}" min="${k === 'burn' ? 0 : 1}" step="1" /></label>`).join('')}</div>
          <div class="model-facts"><span>先验</span><b>Dirichlet(1, …, 1)</b><span>误差</span><b>残差 + 过程误差</b><span>结构</span><b>全局比例 · 无协变量</b></div>
          <p class="run-hint">短链仅用于验证流程。采样完成后，仍须查看全部参数的诊断与科学适用性。</p>
          <button id="run-button" class="button primary">运行模型 ${icon('arrow')}</button>
          <p id="environment" class="environment" aria-live="polite">正在检查 R / JAGS 环境…</p>
        </section>
        <section class="panel task-panel"><div class="section-title"><h2>运行记录</h2><button id="refresh-button" class="icon-button" aria-label="刷新运行记录">${icon('refresh')}</button></div><div id="job-status" class="job-status" role="status" aria-live="polite" aria-atomic="true">准备就绪，运行后将在此显示任务状态。</div><button id="rerun-button" class="button secondary" hidden>用本次输入重新运行</button><div id="job-list" class="job-list"></div><small class="task-hint">记录保存本次输入、端元、配置、日志和结果。</small></section>
      </aside>
    </div>
    <section class="guide panel"><details><summary>填写规则与模型适用条件 <span>展开说明 ${icon('chevron')}</span></summary><div class="guide-grid"><div><h3>混合样本</h3><p><code>Sample</code> 为唯一文本样本名；<code>d13C</code>、<code>d15N</code> 为有限数值。至少 2 个独立样本。保留字段名大小写，不填写公式、单位或缺失值。修改同位素字段后，须手动同步三张表的标题。按 Enter 确认单元格编辑后，表格和配置会自动保存为草稿。</p><h3>来源端元</h3><p><code>Source</code> 唯一且区分大小写；每个同位素填写 <code>Mean</code> 与 <code>SD</code> 列，例如 <code>Meand13C</code>、<code>SDd13C</code>。来源 SD &gt; 0；<code>n</code> 是整数样本量且 ≥ 2，SD 不能用 SE 直接替代。</p></div><div><h3>分馏校正</h3><p>每个来源恰好一行，来源名称集合须与端元表相同。每个同位素填写 Mean 和 SD，SD ≥ 0。MixSIAR 将分馏均值加到来源特征上。示例全零仅为演示，真实分析须有科学依据。</p><h3>适用范围与解释</h3><p>假设样本共享一个全局来源比例，无因子、协变量或浓度依赖。先检查混合样本与校正后来源是否科学合理、来源能否区分；来源过多或高度重叠可能无法识别。比例仅按输入测量基础解释，不能自动视为污染负荷或质量贡献。</p></div><div><h3>如何阅读结果</h3><p>贡献表给出后验均值、中位数、SD 和 95% 边际可信区间；乘以 100 可换为百分比，中位数不必相加为 1。筛查要求经典 Gelman–Rubin PSRF ≤ 1.05、ESS ≥ 400、每链至少保留 1,000 次抽样，并提示逐链 Geweke |z| &gt; 1.96 的参数。阈值不构成收敛或模型正确性的证明。</p><h3>开源能力边界</h3><p>本应用使用 Univer 1.5.0 开源表格编辑、工作簿快照和只读权限；没有接入商业文件转换服务，不提供 .xlsx 导入/导出。JSON 下载包含真实结果与复现参数。</p></div></div></details></section>
    <footer>MixSIAR 模型工作台 <span>本地计算 · 无登录 · 数据留在当前服务的任务目录中</span></footer>
  </main>
  ${renderLonggangDialog(escapeHtml)}`;

const { univerAPI } = createUniver({
  locale: LocaleType.ZH_CN,
  locales: { [LocaleType.ZH_CN]: zhCN },
  presets: [
    UniverSheetsCorePreset({
      container: byId('sheet-container'),
      header: false,
      toolbar: true,
      formulaBar: true,
      disableAutoFocus: true,
    }),
  ],
});

let workbook;

function createSheetData(id, name, rows, readonly = false) {
  const cellData = {};
  rows.forEach((row, r) => {
    cellData[r] = {};
    row.forEach((value, c) => {
      cellData[r][c] = { v: value, s: r === 0 ? 'header' : readonly && c > 0 && typeof value === 'number' ? 'number' : 'body' };
    });
  });
  return {
    id,
    name,
    rowCount: Math.max(readonly ? 60 : 120, rows.length + 20),
    columnCount: Math.max(12, rows[0]?.length ?? 1),
    cellData,
    defaultColumnWidth: readonly ? 145 : 138,
    defaultRowHeight: 29,
    columnData: { 0: { w: readonly ? 235 : 180 } },
    rowData: { 0: { h: 34 } },
    freeze: { startRow: 1, startColumn: 1, xSplit: 1, ySplit: 1 },
  };
}

function buildWorkbookSnapshot(id, tables, titles, readonly = false) {
  return {
    id,
    name: readonly ? 'MixSIAR 分析结果（只读）' : 'MixSIAR 输入数据',
    locale: LocaleType.ZH_CN,
    sheetOrder: Object.keys(tables),
    sheets: Object.fromEntries(Object.entries(tables).map(([k, rows]) => [k, createSheetData(k, titles[k] ?? k, rows, readonly)])),
    styles: {
      header: { bg: { rgb: '#e8f2ef' }, cl: { rgb: '#184d46' }, bl: 1, fs: 12 },
      body: { fs: 12, cl: { rgb: '#293d42' } },
      number: { fs: 12, cl: { rgb: '#293d42' }, n: { pattern: '0.0000' } },
    },
  };
}

function mountWorkbook(snapshot, readonly = false) {
  if (workbook) univerAPI.disposeUnit(workbook.getId());
  workbook = univerAPI.createWorkbook(snapshot);
  if (readonly) workbook.setEditable(false);
}

function readTablesFromWorkbook() {
  const snapshot = activeView === 'input' ? workbook.save() : savedInputSnapshot;
  return Object.fromEntries(
    Object.keys(sheetNames).map((key) => {
      const cellData = snapshot.sheets[key]?.cellData ?? {};
      let maxRow = 0;
      let maxCol = example.tables[key][0].length - 1;
      for (const [r, rowObj] of Object.entries(cellData)) {
        for (const [c, cell] of Object.entries(rowObj)) {
          if (cell && (cell.f || cell.p || (cell.v !== null && cell.v !== undefined && cell.v !== ''))) {
            maxRow = Math.max(maxRow, Number(r));
            maxCol = Math.max(maxCol, Number(c));
          }
        }
      }
      const rows = Array.from({ length: maxRow + 1 }, (_, r) =>
        Array.from({ length: maxCol + 1 }, (__, c) => {
          const cell = cellData[r]?.[c];
          if (cell?.f) return String(cell.f);
          if (cell?.p) return cell.p.body?.dataStream?.replace(/\r?\n$/, '') ?? '';
          return cell?.v ?? null;
        }),
      );
      const headerLen = Math.max(1, ...rows[0].map((v, idx) => (v === null || v === '' ? 0 : idx + 1)));
      rows[0] = rows[0].slice(0, headerLen);
      return [key, rows];
    }),
  );
}

function collectInput() {
  return {
    isotopes: byId('isotopes').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    tables: readTablesFromWorkbook(),
    config: Object.fromEntries(configKeys.map((k) => [k, byId(k).valueAsNumber])),
    datasetName: draftState.drafts[draftState.selected]?.name ?? datasetTitles[draftState.selected],
  };
}

async function commitEditingCell() {
  if (activeView === 'input' && workbook.isCellEditing() && !(await workbook.endEditingAsync(true))) {
    showIssues([{ sheet: 'config', row: 1, column: 1, message: '单元格编辑尚未保存，请按 Enter 完成编辑后重试。' }]);
    return false;
  }
  return true;
}

async function switchView(nextView) {
  if (nextView === activeView) return;
  if (nextView === 'result') {
    if (!activeJob?.result) return;
    const targetJob = activeJob;
    if (!(await commitEditingCell()) || activeJob !== targetJob || activeView === 'result') return;
    savedInputSnapshot = workbook.save();
    mountWorkbook(buildResultWorkbook(activeJob), true);
    renderedResultJobId = activeJob.id;
  } else {
    mountWorkbook(savedInputSnapshot);
  }
  activeView = nextView;
  byId('input-tab').setAttribute('aria-selected', String(activeView === 'input'));
  byId('result-tab').setAttribute('aria-selected', String(activeView === 'result'));
  byId('input-tab').tabIndex = activeView === 'input' ? 0 : -1;
  byId('result-tab').tabIndex = activeView === 'result' ? 0 : -1;
  byId('workbook-panel').setAttribute('aria-labelledby', `${activeView}-tab`);
  byId('input-tools').hidden = byId('input-note').hidden = activeView !== 'input';
  byId('import-panel').hidden = activeView !== 'input';
  byId('result-tools').hidden = byId('result-note').hidden = activeView !== 'result';
  byId('sheet-badge').textContent = activeView === 'input' ? '3 个工作表 · 可编辑' : '贡献 · 诊断 · 参数 · 只读';
  byId('table-state').textContent = activeView === 'input' ? '直接编辑 · 先检查，再运行' : '结果已锁定 · 请结合诊断解释';
  byId('issues').hidden = true;
}

function columnLetters(col) {
  let out = '';
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

function showIssues(issues) {
  void switchView('input');
  byId('issues').hidden = false;
  byId('issues').className = issues.length ? 'issues invalid' : 'issues valid';
  byId('issues').innerHTML = issues.length
    ? `<strong>发现 ${issues.length} 处问题，点击定位单元格</strong><div>${issues
        .map(
          (issue, idx) =>
            `<button class="issue-item" data-issue="${idx}"><b>${escapeHtml(sheetNames[issue.sheet] ?? '模型配置')} ${
              issue.sheet === 'config' ? '' : columnLetters(issue.column) + issue.row
            }</b> ${escapeHtml(issue.message)}</button>`,
        )
        .join('')}</div>`
    : '<strong>数据格式检查通过。</strong> 提交后服务器会再次校验；结构有效不等于科学适用。';
  byId('issues').querySelectorAll('[data-issue]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const issue = issues[Number(btn.dataset.issue)];
      if (issue.sheet === 'config') {
        byId('isotopes').focus();
        return;
      }
      const sheet = workbook.getSheetBySheetId(issue.sheet);
      if (sheet) {
        workbook.setActiveSheet(sheet);
        sheet.getRange(issue.row - 1, issue.column - 1).activate();
        sheet.scrollToCell(issue.row - 1, issue.column - 1);
      }
    }),
  );
  if (issues.length) byId('issues').querySelector('button')?.focus();
}

function buildResultWorkbook(job) {
  const res = job.result;
  const paramRows = Object.entries(res.parameters).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
  const sheets = {
    posterior: [
      ['来源 Source', '后验均值 (0–1)', '后验中位数 (0–1)', '后验 SD (0–1)', '95% CI 下限', '95% CI 上限'],
      ...res.summary.map((r) => [r.source, r.mean, r.median, r.sd, r.q025, r.q975]),
    ],
    diagnostics: [
      ['参数', '是否贡献参数', '经典 PSRF', 'PSRF 97.5% 上限', 'ESS', '逐链 Geweke z', '筛查状态'],
      ...res.diagnostics.map((r) => [
        r.parameter,
        r.isContribution ? '是' : '否',
        r.gelman,
        r.gelmanUpper,
        r.ess,
        r.geweke.map((z) => (z === null ? 'NA' : z.toFixed(4))).join(' / '),
        r.status,
      ]),
    ],
    parameters: [
      ['运行信息', '值'],
      ['任务 ID', job.id],
      ['开始时间', res.startedAt],
      ['完成时间', res.completedAt],
      ['运行秒数', res.elapsedSeconds],
      ['保留样本量', JSON.stringify(res.sampleCount)],
      ['来源顺序', res.sourceOrder.join(', ')],
      ...paramRows,
      ...Object.entries(res.runtime).map(([k, v]) => [`版本 ${k}`, v]),
      ['诊断阈值', JSON.stringify(res.convergence.thresholds)],
      ['汇总单位', '贡献比例为0–1；乘100换为%；区间为95%边际后验可信区间。'],
      ['模型范围', '全局来源比例；无因子、协变量、随机效应或浓度依赖。'],
    ],
  };
  return buildWorkbookSnapshot(`result-${job.id}`, sheets, { posterior: '来源贡献', diagnostics: '收敛诊断', parameters: '运行参数' }, true);
}

function renderResultBanner(job) {
  const res = job.result;
  byId('result-tab').disabled = false;
  byId('result-dataset').textContent = job.datasetName;
  byId('input-download').href = `/api/jobs/${encodeURIComponent(job.id)}/files/input.json`;
  const warnings = res.convergence.warnings ?? [];
  byId('result-note').className = warnings.length ? 'result-note warning' : 'result-note';
  byId('result-note').innerHTML = `<strong>${warnings.length ? '需要复核：存在收敛或采样提示' : '采样完成：请继续检查全部诊断'}</strong><span>${
    warnings.length ? warnings.map(escapeHtml).join('；') : '阈值仅用于筛查；通过诊断不证明来源设置或模型假设正确。'
  }</span><span>本次结果：${escapeHtml(job.id)}</span><div class="artifact-links">${[
    ['trace_global.pdf', '贡献轨迹 PDF'],
    ['isospace_1_2.pdf', '同位素空间 PDF'],
    ['source_mapping.csv', '来源映射 CSV'],
    ['run.log', '运行日志'],
  ]
    .map(([file, label]) => `<a href="/api/jobs/${encodeURIComponent(job.id)}/files/${file}" download>${label} ↓</a>`)
    .join('')}</div>`;
  if (activeView === 'result' && renderedResultJobId !== job.id) {
    mountWorkbook(buildResultWorkbook(job), true);
    renderedResultJobId = job.id;
  }
}

async function apiJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.error?.message ?? data.error ?? data.message ?? `请求失败 (${res.status})`);
    err.issues = data.errors;
    throw err;
  }
  return data;
}

const toDraftRecord = (input) => ({
  isotopes: input.isotopes.join(', '),
  tables: input.tables,
  config: Object.fromEntries(configKeys.map((k) => [k, String(input.config[k])])),
  name: input.datasetName,
});

function applySelectedDraft() {
  const key = draftState.selected;
  const draft = draftState.drafts[key];
  mountWorkbook(buildWorkbookSnapshot('mixsiar-input', draft.tables, sheetNames));
  byId('isotopes').value = draft.isotopes;
  for (const k of configKeys) byId(k).value = draft.config[k];
  const matches = (preset) => configKeys.every((k) => String(preset[k]) === draft.config[k]);
  byId('preset').value = matches(defaultConfig) ? 'short' : matches(normalConfig) ? 'normal' : 'custom';
  byId('dataset').value = key;
  const importedOpt = byId('dataset').options[3];
  importedOpt.hidden = importedOpt.disabled = !draftState.drafts.imported;
  importedOpt.textContent = draftState.drafts.imported?.name ?? datasetTitles.imported;
  byId('example-button').hidden = !Object.hasOwn(builtinExamples, key);
  byId('app').querySelector('.sample-badge').hidden = !Object.hasOwn(builtinExamples, key) && !draft.name?.startsWith('人工示例');
  byId('field-notice').textContent = key === 'field' ? '请核对点位和资料来源，并补全混合样、端元和分馏设置后运行。' : '';
  byId('issues').hidden = true;
}

function persistDraft() {
  draftState.updatedAt = Math.max(Date.now(), draftState.updatedAt + 1);
  const stamp = draftState.updatedAt;
  const payload = JSON.stringify(draftState);
  try {
    localStorage.setItem(draftStorageKey, payload);
  } catch {}
  byId('draft-status').textContent = '正在保存草稿…';
  apiJson('/api/draft', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: new Blob([payload]).size < 64 * 1024,
  })
    .then(() => {
      if (draftState.updatedAt === stamp) byId('draft-status').textContent = '草稿已保存';
    })
    .catch((err) => {
      if (draftState.updatedAt === stamp) byId('draft-status').textContent = `草稿未同步到磁盘：${err.message}`;
    });
}

function captureCurrentDraft() {
  const key = draftState.selected;
  const prev = draftState.drafts[key];
  const next = {
    isotopes: byId('isotopes').value,
    tables: readTablesFromWorkbook(),
    config: Object.fromEntries(configKeys.map((k) => [k, byId(k).value])),
    name: prev?.name,
  };
  if (JSON.stringify(prev) !== JSON.stringify(next)) {
    draftState.drafts[key] = next;
    persistDraft();
  }
}

async function selectDataset(key, overrideDraft) {
  if (switchingDataset) return false;
  switchingDataset = true;
  const selectEl = byId('dataset');
  selectEl.disabled = true;
  try {
    if (!(await commitEditingCell())) return false;
    captureCurrentDraft();
    const existing = draftState.drafts[key];
    let target = overrideDraft ?? existing;
    let notice = '';
    if (!target && key === 'field') {
      const previousJob = (await apiJson('/api/jobs')).find((j) => j.nitrate && j.synthetic === false);
      if (previousJob) {
        target = toDraftRecord({ ...(await apiJson(`/api/jobs/${previousJob.id}/input`)), datasetName: undefined });
        notice = `已恢复历史任务 ${previousJob.id.slice(0, 8)} 的硝酸盐输入，请核对采样地点。`;
      } else {
        target = toDraftRecord(nitrateFieldDraft);
        notice = '未找到上次实测填写记录。已载入端元资料草稿，缺测项留空。';
      }
    }
    if (!target && (key === 'carbon' || key === 'nitrate')) target = toDraftRecord(builtinExamples[key]);
    if (!target) return false;
    await switchView('input');
    draftState.selected = key;
    draftState.drafts[key] = target;
    applySelectedDraft();
    if (notice) byId('field-notice').textContent = notice;
    persistDraft();
    return true;
  } catch (err) {
    byId('draft-status').textContent = `无法切换数据集：${err.message}`;
    return false;
  } finally {
    selectEl.value = draftState.selected;
    selectEl.disabled = false;
    switchingDataset = false;
  }
}

function updateRunButtons() {
  const busy = submitting || activeJob?.status === 'queued' || activeJob?.status === 'running';
  byId('run-button').disabled = busy;
  byId('run-button').setAttribute('aria-busy', String(!!busy));
  byId('run-button').innerHTML = busy ? '<span class="spinner"></span> 等待模型完成' : `运行模型 ${icon('arrow')}`;
  byId('rerun-button').disabled = busy;
  byId('rerun-button').hidden = !activeJob || !['succeeded', 'failed'].includes(activeJob.status);
}

function renderJobStatus(job) {
  const errText = typeof job.error === 'object' ? job.error.message : job.error;
  byId('job-status').className = `job-status ${job.status}`;
  const html = `<div class="status-title"><span class="${job.status === 'running' || job.status === 'queued' ? 'spinner' : 'status-dot'}"></span><strong>${statusLabels[job.status]}</strong></div><p>${escapeHtml(job.datasetName)}</p><code>${escapeHtml(job.id)}</code><p>${escapeHtml(
    errText ||
      (job.status === 'queued'
        ? '已进入队列，等待独立 R 进程。'
        : job.status === 'running'
          ? 'R / JAGS 正在采样。页面可继续使用，请耐心等待。'
          : job.status === 'succeeded'
            ? `真实采样已完成，耗时 ${job.result?.elapsedSeconds ?? '—'} 秒。`
            : '模型未生成结果，请检查环境和输入。'),
  )}</p>`;
  if (byId('job-status').innerHTML !== html) byId('job-status').innerHTML = html;
  updateRunButtons();
}

async function loadJob(id, openResult = false) {
  window.clearTimeout(pollTimer);
  const token = ++pollToken;
  try {
    const job = await apiJson(`/api/jobs/${encodeURIComponent(id)}`);
    if (token !== pollToken) return;
    if (job.status !== 'succeeded') {
      await switchView('input');
      byId('result-tab').disabled = true;
    }
    activeJob = job;
    byId('job-list')
      .querySelectorAll('[data-id]')
      .forEach((btn) => btn.setAttribute('aria-current', String(btn.dataset.id === job.id)));
    try {
      localStorage.setItem('mixsiar:last-job', id);
    } catch {}
    renderJobStatus(job);
    if (job.status === 'succeeded' && job.result) {
      renderResultBanner(job);
      if (openResult) await switchView('result');
    }
    if (job.status === 'queued' || job.status === 'running') {
      pollTimer = window.setTimeout(() => void loadJob(id, true), 1800);
    } else {
      await refreshJobList();
    }
  } catch (err) {
    if (token !== pollToken) return;
    byId('job-status').textContent = `无法读取任务：${err.message}。点击刷新可重试。`;
    updateRunButtons();
  }
}

async function refreshJobList() {
  try {
    const raw = await apiJson('/api/jobs');
    const jobs = Array.isArray(raw) ? raw : raw.jobs;
    const listEl = byId('job-list');
    const scrollTop = listEl.scrollTop;
    const focusedId = document.activeElement?.dataset?.id;
    listEl.innerHTML = jobs.length
      ? jobs
          .map((job) => {
            const stamp = job.finishedAt ?? job.createdAt;
            return `<button class="job-item" data-state="${job.status}" aria-current="${job.id === activeJob?.id}" data-id="${escapeHtml(job.id)}"><span><b>${escapeHtml(job.datasetName)}</b><small>${statusLabels[job.status]} · ${stamp ? new Date(stamp).toLocaleString('zh-CN') : '已保存任务'}</small></span><span class="job-arrow">${icon('chevron')}</span></button>`;
          })
          .join('')
      : '<p class="empty-jobs">尚无模型任务</p>';
    listEl.scrollTop = scrollTop;
    listEl.querySelectorAll('[data-id]').forEach((btn) => {
      btn.addEventListener('click', () => void loadJob(btn.dataset.id, true));
      if (btn.dataset.id === focusedId) btn.focus({ preventScroll: true });
    });
  } catch (err) {
    byId('job-list').textContent = `无法加载记录：${err.message}`;
  }
}

async function submitRun(rerunJob) {
  if (submitting || activeJob?.status === 'queued' || activeJob?.status === 'running') return;
  submitting = true;
  updateRunButtons();
  try {
    if (!rerunJob && !(await commitEditingCell())) return;
    const payloadObj = rerunJob
      ? { ...(await apiJson(`/api/jobs/${rerunJob.id}/input`)), datasetName: rerunJob.datasetName }
      : collectInput();
    const issues = validate(payloadObj);
    if (issues.length) {
      if (rerunJob) throw new Error('保存的输入未通过当前版本的格式检查。');
      showIssues(issues);
      return;
    }
    const body = JSON.stringify(payloadObj);
    if (body !== lastSubmittedPayload || !idempotencyKey) {
      lastSubmittedPayload = body;
      idempotencyKey = crypto.randomUUID();
    }
    const created = await apiJson('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body,
    });
    idempotencyKey = undefined;
    await loadJob(created.id, true);
    void refreshJobList();
  } catch (err) {
    if (!rerunJob && err.issues?.length) showIssues(err.issues);
    byId('job-status').className = 'job-status failed';
    byId('job-status').textContent = `提交失败：${err.message}`;
  } finally {
    submitting = false;
    updateRunButtons();
  }
}

async function refreshHealth() {
  try {
    const res = await apiJson('/api/health');
    const rt = res.runtime ?? res.environment ?? res;
    const versions = rt.runtime ?? rt;
    const text = versions.MixSIAR
      ? `MixSIAR ${versions.MixSIAR} · JAGS ${versions.JAGS ?? '已连接'}`
      : rt.ok === false
        ? String(rt.error ?? '环境未就绪，请运行 pnpm run doctor。')
        : '后端已连接 · 任务将检查 R / JAGS';
    byId('environment').textContent = text;
    byId('environment').dataset.state = rt.ok === false ? 'error' : versions.MixSIAR ? 'ready' : 'pending';
    byId('environment').title = JSON.stringify(res);
  } catch (err) {
    byId('environment').dataset.state = 'error';
    byId('environment').textContent = `后端环境未就绪：${err.message}`;
  }
}

byId('longgang-demo-button').addEventListener('click', () => byId('longgang-demo').showModal());
for (const [btnId, dsKey] of [
  ['load-nitrate-demo', 'nitrate'],
  ['open-nitrate-field', 'field'],
]) {
  byId(btnId).addEventListener('click', async () => {
    byId('longgang-demo').close();
    await selectDataset(dsKey);
  });
}
byId('dataset').addEventListener('change', () => void selectDataset(byId('dataset').value));
byId('input-tab').addEventListener('click', () => void switchView('input'));
byId('result-tab').addEventListener('click', () => void switchView('result'));
byId('input-tab').parentElement.addEventListener('keydown', async (ev) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
  ev.preventDefault();
  const enabled = ['input', 'result'].filter((k) => !byId(`${k}-tab`).disabled);
  const next =
    ev.key === 'Home' ? enabled[0] : ev.key === 'End' ? enabled[enabled.length - 1] : enabled[(enabled.indexOf(activeView) + 1) % enabled.length];
  await switchView(next);
  byId(`${activeView}-tab`).focus();
});
byId('validate-button').addEventListener('click', async () => {
  if (await commitEditingCell()) showIssues(validate(collectInput()));
});
byId('run-button').addEventListener('click', () => void submitRun());
byId('rerun-button').addEventListener('click', () => {
  if (activeJob) void submitRun(activeJob);
});
byId('refresh-button').addEventListener('click', () => {
  void refreshJobList();
  void refreshHealth();
  if (activeJob) void loadJob(activeJob.id);
});
byId('example-button').addEventListener('click', () => {
  const key = draftState.selected;
  if ((key === 'carbon' || key === 'nitrate') && window.confirm('恢复当前教学示例原始三张表和采样参数？此示例的草稿修改会被替换。')) {
    void selectDataset(key, toDraftRecord(builtinExamples[key]));
  }
});
byId('preset').addEventListener('change', () => {
  const val = byId('preset').value;
  if (val === 'custom') return;
  const preset = val === 'normal' ? normalConfig : defaultConfig;
  for (const [k, v] of Object.entries(preset)) byId(k).value = String(v);
  captureCurrentDraft();
});
for (const k of configKeys) {
  byId(k).addEventListener('input', () => {
    byId('preset').value = 'custom';
    captureCurrentDraft();
  });
}
byId('isotopes').addEventListener('input', captureCurrentDraft);
univerAPI.addEvent(univerAPI.Event.SheetValueChanged, () => queueMicrotask(captureCurrentDraft));
byId('download-button').addEventListener('click', () => {
  if (!activeJob?.result) return;
  const blob = new Blob([JSON.stringify({ taskId: activeJob.id, datasetName: activeJob.datasetName, ...activeJob.result }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `mixsiar-${activeJob.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

async function bootstrap() {
  let localDraft = null;
  let lastJobId = null;
  try {
    localDraft = JSON.parse(localStorage.getItem(draftStorageKey) ?? 'null');
    lastJobId = localStorage.getItem('mixsiar:last-job');
  } catch {}
  try {
    const serverDraft = await apiJson('/api/draft');
    const localNewer = localDraft && localDraft.updatedAt > (serverDraft?.updatedAt ?? 0);
    draftState = (localNewer ? localDraft : serverDraft) ?? draftState;
    byId('draft-status').textContent = draftState.updatedAt ? '已恢复草稿' : '编辑后自动保存草稿';
    if (localNewer) persistDraft();
  } catch (err) {
    if (localDraft) draftState = localDraft;
    byId('draft-status').textContent = `无法读取磁盘草稿：${err.message}`;
  }
  draftState.drafts[draftState.selected] ??= toDraftRecord(example);
  applySelectedDraft();
  document.querySelector('.workspace')?.removeAttribute('inert');
  void refreshHealth();
  void refreshJobList();
  if (lastJobId) void loadJob(lastJobId);
}
void bootstrap();

const desktopApp = window.desktopApp;
if (desktopApp) {
  byId('setup-button').hidden = false;
  byId('setup-button').addEventListener('click', () => void desktopApp.openSetup());
  desktopApp.onSetupComplete((jobId) => {
    void refreshHealth();
    void refreshJobList();
    void loadJob(jobId, true);
  });
}

function downloadTemplate(kind) {
  const content =
    kind === 'json'
      ? JSON.stringify({ ...example, _说明: '人工教学数据仅用于流程验证。替换tables中的数据；所有列必填，δ和SD单位‰，n为整数，无公式或NA。' }, null, 2)
      : toCsv(example.tables[kind]);
  const url = URL.createObjectURL(new Blob([content], { type: kind === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = kind === 'json' ? 'mixsiar-template.json' : `${kind}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
byId('import-panel')
  .querySelectorAll('[data-template]')
  .forEach((btn) => btn.addEventListener('click', () => downloadTemplate(btn.dataset.template)));

async function readUtf8File(file) {
  if (!file) throw new Error('请选择全部三个CSV文件，或选择整套JSON文件。');
  if (file.size > 2 * 1024 * 1024) throw new Error(`${file.name} 超过2MB，请减少样本行数。`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, '');
  } catch {
    throw new Error(`${file.name} 不是有效UTF-8文本。请在Excel中另存为“CSV UTF-8（逗号分隔）”，不要仅修改扩展名。`);
  }
}

let importing = false;
async function handleImport(isJson) {
  if (importing) return;
  importing = true;
  const statusEl = byId('import-status');
  byId('import-csv').disabled = true;
  try {
    let parsed;
    if (isJson) {
      try {
        parsed = JSON.parse(await readUtf8File(byId('file-json').files?.[0]));
      } catch (err) {
        throw err instanceof SyntaxError ? new Error('JSON格式无效，请使用整套JSON模板，保留双引号和逗号。') : err;
      }
    } else {
      const files = Object.fromEntries(await Promise.all(Object.keys(sheetNames).map(async (k) => [k, await readUtf8File(byId(`file-${k}`).files?.[0])])));
      parsed = importTables(files, collectInput().config);
    }
    if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > 2 * 1024 * 1024) {
      throw new Error('整套数据超过2MB，请减少样本行数。');
    }
    const issues = validate(parsed);
    if (issues.length) {
      throw new Error(issues.map((i) => `${sheetNames[i.sheet] ?? '模型配置'} ${columnLetters(i.column)}${i.row}：${i.message}`).join('；'));
    }
    if (draftState.drafts.imported && !window.confirm('导入检查通过。替换上一次导入的数据草稿？')) {
      statusEl.textContent = '已取消导入。';
      return;
    }
    const isSynthetic = parsed.tables.sources.slice(1).some((r) => /^SYNTHETIC_/i.test(String(r[0])));
    const fileName = byId(isJson ? 'file-json' : 'file-mixture').files?.[0]?.name ?? datasetTitles.imported;
    const datasetName = (isSynthetic ? `人工示例 · ${fileName}` : fileName).slice(0, 200);
    if (!(await selectDataset('imported', toDraftRecord({ ...parsed, datasetName })))) {
      throw new Error('无法载入导入数据。');
    }
    statusEl.dataset.state = 'success';
    statusEl.textContent = '导入成功。请核对数据，点击“检查数据”，再运行模型。数据格式通过不代表模型科学适用。';
  } catch (err) {
    statusEl.dataset.state = 'error';
    statusEl.textContent = `导入失败：${err.message}。请按模板修正后重新选择文件；当前表格未被替换。`;
  } finally {
    importing = false;
    byId('import-csv').disabled = false;
  }
}

byId('import-csv').addEventListener('click', () => void handleImport(false));
byId('file-json').addEventListener('change', () => void handleImport(true));

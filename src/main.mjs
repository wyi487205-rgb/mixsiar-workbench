import { createUniver, LocaleType, zhCN, UniverSheetsCorePreset } from './univer-sheets.js';
import * as model from '../shared/model.mjs';
import { importTables, toCsv } from '../shared/data-files.mjs';
import { nitrateDemo, nitrateFieldDraft, renderLonggangDialog } from './longgang-demo.mjs';
import {
  createDraftScheduler,
  filterJobs,
  syncTableHeaders,
  readSheetRows,
  nextTabId,
  fallbackComputeMcmcSummary,
} from './state.mjs';
import { renderResultOverviewHtml, renderDiagnosticsTable } from './results-view.mjs';

const { sheetNames, defaultConfig, example, validate } = model;
const computeMcmcSummary =
  typeof model.computeMcmcSummary === 'function' ? model.computeMcmcSummary : fallbackComputeMcmcSummary;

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
const desktopApp = window.desktopApp;

let draftState = { updatedAt: 0, selected: 'carbon', drafts: {} };
let switchingDataset = false;
let activeStage = 'config';
let activeResultSubtab = 'overview';
let sheetMode = 'input';
let mountingWorkbook = false;
let savedInputSnapshot = null;
let renderedResultJobId = '';

let allJobs = [];
let jobFilter = 'all';
let diagFilter = 'all';
let runningJob = null;
let selectedJob = null;
let resultJob = null;
let lastLogText = '';
let lastLogJobId = '';
let logPollTick = 0;
let pollTimer = 0;
let elapsedTimer = 0;
let pollToken = 0;
let submitting = false;
let idempotencyKey;
let lastSubmittedPayload = '';
let lastDialogTrigger = null;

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
    <a class="brand" href="/" aria-label="MixSIAR 工作台首页">
      <span class="brand-mark" aria-hidden="true">δ</span>
      <span>MixSIAR <span class="brand-sub">WORKBENCH</span></span>
    </a>
    <nav class="stage-nav" role="tablist" aria-label="工作台流程">
      <button id="stage-tab-config" class="stage-tab" role="tab" aria-selected="true" aria-controls="stage-config" tabindex="0">01 数据与配置</button>
      <button id="stage-tab-run" class="stage-tab" role="tab" aria-selected="false" aria-controls="stage-run" tabindex="-1">
        02 模型运行
        <span id="run-tab-dot" class="pulse-dot" hidden aria-hidden="true"></span>
        <span id="run-tab-badge" class="tab-badge" hidden></span>
      </button>
      <button id="stage-tab-results" class="stage-tab" role="tab" aria-selected="false" aria-controls="stage-results" tabindex="-1">
        03 结果与诊断
        <span id="results-tab-dot" class="status-dot" hidden aria-hidden="true"></span>
        <span id="results-tab-sr" class="sr-only"></span>
      </button>
    </nav>
    <div class="topbar-actions">
      ${
        desktopApp
          ? '<button id="env-pill" type="button" class="env-pill" title="点击打开环境设置向导"><span class="status-dot" aria-hidden="true"></span><span id="env-pill-text">检查环境中…</span></button>'
          : '<span id="env-pill" class="env-pill" title="运行环境状态"><span class="status-dot" aria-hidden="true"></span><span id="env-pill-text">检查环境中…</span></span>'
      }
      <button id="guide-button" type="button" class="button quiet" aria-haspopup="dialog">填写规则</button>
    </div>
  </header>

  <main id="main-content" tabindex="-1">
    <div id="workspace-shell" inert>
      <section id="stage-config" class="stage-panel" role="tabpanel" aria-labelledby="stage-tab-config">
        <div class="workspace-grid">
          <section class="panel data-panel">
            <div class="sheet-tools">
              <div class="sheet-tools-left">
                <label class="sr-only" for="dataset">教学示例或当前数据集</label>
                <select id="dataset" class="dataset-select">
                  ${['carbon', 'nitrate', 'field', 'imported'].map((k) => `<option value="${k}">${datasetTitles[k]}</option>`).join('')}
                </select>
                <span id="sample-badge" class="sample-badge">人工示例 · 仅验证流程</span>
                <span id="field-draft-badge" class="field-draft-badge" hidden>文献候选草稿 · 缺测与代表性待核实</span>
                <span id="table-metrics" class="table-metrics"></span>
              </div>
              <div class="button-group">
                <button id="import-open-button" type="button" class="button quiet" aria-haspopup="dialog">导入 / 模板</button>
                <button id="longgang-demo-button" type="button" class="button quiet" aria-haspopup="dialog">硝酸盐资料</button>
                <button id="example-button" type="button" class="button quiet">重载示例</button>
                <button id="validate-button" type="button" class="button secondary">检查数据</button>
              </div>
            </div>
            <div id="input-note" class="input-note">
              <span class="info-icon">${icon('info')}</span>
              <p>双击单元格编辑，Enter 确认，底部切换三张工作表。<b id="field-notice"></b></p>
            </div>
            <div id="issues" class="issues" role="status" aria-live="polite" hidden></div>
            <div id="input-sheet-slot" class="sheet-slot">
              <div id="sheet-host">
                <div id="sheet-container" role="region" aria-label="Univer 在线表格"></div>
              </div>
            </div>
            <div class="sheet-foot">
              <span><span class="dot" aria-hidden="true"></span><span id="table-state">直接编辑 · 先检查，再运行</span></span>
              <span id="draft-status" role="status">正在读取草稿…</span>
            </div>
          </section>

          <aside class="panel settings">
            <div class="section-title">
              <h2>模型配置</h2>
              <span class="tag">基础全局模型</span>
            </div>
            <div class="field">
              <div class="field-row">
                <label for="isotopes">同位素字段名</label>
                <button id="sync-headers-button" type="button" class="inline-link-btn">同步三表表头</button>
              </div>
              <input id="isotopes" value="d13C, d15N" spellcheck="false" autocomplete="off" aria-describedby="isotope-help" />
              <small id="isotope-help">1–4 个 d 开头字段，逗号分隔；δ 单位 ‰，参考标度须一致。</small>
            </div>
            <label class="field">
              采样方案
              <select id="preset">
                <option value="short">流程验证 · 6,000 次/链</option>
                <option value="normal">常规起点 · 100,000 次/链</option>
                <option value="custom">自定义参数</option>
              </select>
            </label>
            <div class="config-grid">
              ${Object.entries(configLabels)
                .map(
                  ([k, label]) =>
                    `<label class="field${k === 'seed' ? ' wide' : ''}">${label}<input type="number" id="${k}" value="${defaultConfig[k]}" min="${k === 'burn' ? 0 : 1}" step="1" /></label>`,
                )
                .join('')}
            </div>
            <div id="mcmc-summary" class="mcmc-summary" aria-live="polite"></div>
            <div class="model-facts">
              <span>先验</span><b>Dirichlet(1, …, 1)</b>
              <span>误差</span><b>残差 + 过程误差</b>
              <span>结构</span><b>全局比例 · 无协变量</b>
            </div>
            <div class="run-actions-stack">
              <button id="run-button" type="button" class="button primary full-width">检查并运行模型 ${icon('arrow')}</button>
              <button id="jump-to-run-link" type="button" class="button secondary full-width" hidden>查看后台运行进度 →</button>
            </div>
            <div id="submit-error" class="submit-error" role="alert" hidden></div>
          </aside>
        </div>
      </section>

      <section id="stage-run" class="stage-panel" role="tabpanel" aria-labelledby="stage-tab-run" hidden>
        <div class="panel run-preflight">
          <div class="preflight-info">
            <h2>当前工作区待提交概要</h2>
            <p id="preflight-summary">正在读取配置…</p>
          </div>
          <div class="preflight-actions">
            <button id="back-to-config-button" type="button" class="button secondary">返回修改数据</button>
            <button id="run-from-stage2-button" type="button" class="button primary">检查并运行模型 ${icon('arrow')}</button>
          </div>
          <div id="stage2-submit-error" class="submit-error" role="alert" hidden></div>
        </div>

        <div class="run-console">
          <section class="panel history-panel">
            <div class="section-title">
              <h2>运行记录</h2>
              <span id="job-count-badge" class="tag">0</span>
              <button id="refresh-button" type="button" class="icon-button" aria-label="刷新运行记录">${icon('refresh')}</button>
            </div>
            <div id="job-filters" class="filter-group" role="group" aria-label="按状态筛选运行记录">
              <button type="button" class="filter-pill" data-job-filter="all" aria-pressed="true">全部</button>
              <button type="button" class="filter-pill" data-job-filter="active" aria-pressed="false">进行中</button>
              <button type="button" class="filter-pill" data-job-filter="succeeded" aria-pressed="false">成功</button>
              <button type="button" class="filter-pill" data-job-filter="failed" aria-pressed="false">失败</button>
            </div>
            <div id="job-list" class="job-list"></div>
          </section>

          <section class="panel console-panel">
            <div id="running-banner" class="running-banner" hidden>
              <span id="running-banner-text"></span>
              <button id="switch-to-running-button" type="button" class="button secondary">切回查看</button>
            </div>
            <div id="job-status" class="job-status">
              <p class="empty-jobs">尚无运行记录。在「01 数据与配置」检查数据后点击“检查并运行模型”，即可在此追踪采样进度与日志。</p>
            </div>
            <div class="log-terminal">
              <div class="log-terminal-head">
                <strong>运行日志 (run.log)</strong>
                <div class="log-terminal-actions">
                  <span id="log-meta">未选择任务</span>
                  <button id="copy-log-button" type="button" class="log-copy-btn" disabled>复制日志</button>
                </div>
              </div>
              <pre id="job-log-content" tabindex="0">等待 Rscript 进程写入日志…</pre>
            </div>
          </section>
        </div>
      </section>

      <section id="stage-results" class="stage-panel" role="tabpanel" aria-labelledby="stage-tab-results" hidden>
        <div id="results-empty" class="panel results-empty-card">
          <h2>尚无已完成的采样结果</h2>
          <p>请先在「01 数据与配置」准备数据并运行模型，或在「02 模型运行」查看历史任务。</p>
          <div class="results-empty-actions">
            <button id="empty-to-config" type="button" class="button primary">前往数据与配置</button>
            <button id="empty-to-run" type="button" class="button secondary">前往模型运行查看记录</button>
          </div>
        </div>

        <div id="results-content" hidden>
          <div class="panel results-header">
            <div class="results-header-left">
              <label class="sr-only" for="result-job-select">选择已完成任务</label>
              <select id="result-job-select" class="dataset-select"></select>
              <span id="result-dataset" class="subtle"></span>
              <span id="result-sample-badge" class="sample-badge" hidden>人工示例 · 仅验证流程</span>
            </div>
            <div class="sub-tablist" role="tablist" aria-label="结果视图">
              <button id="result-subtab-overview" type="button" class="sub-tab" role="tab" aria-selected="true" aria-controls="result-overview-panel" tabindex="0">可视化概览</button>
              <button id="result-subtab-sheet" type="button" class="sub-tab" role="tab" aria-selected="false" aria-controls="result-sheet-panel" tabindex="-1">只读结果工作表</button>
            </div>
            <div class="results-header-right">
              <a id="input-download" class="button quiet" download>下载本次输入 JSON ↓</a>
              <button id="download-button" type="button" class="button secondary">导出结果 JSON ↓</button>
            </div>
          </div>

          <div id="result-overview-panel" role="tabpanel" aria-labelledby="result-subtab-overview"></div>
          <div id="result-sheet-panel" class="panel data-panel" role="tabpanel" aria-labelledby="result-subtab-sheet" hidden>
            <div id="result-sheet-slot" class="sheet-slot"></div>
            <div class="sheet-foot">
              <span>只读结果工作表 · 贡献 / 收敛诊断 / 运行参数</span>
              <span>请结合「可视化概览」中的诊断阈值解释</span>
            </div>
          </div>
        </div>
      </section>

      <div id="sheet-offstage-park" aria-hidden="true"></div>
    </div>
  </main>

  <dialog id="import-dialog" class="panel demo-dialog" aria-labelledby="import-dialog-title">
    <div class="demo-heading">
      <h2 id="import-dialog-title">导入自有数据与下载模板</h2>
      <form method="dialog"><button type="submit" class="button secondary" autofocus>关闭</button></form>
    </div>
    <p>先下载并替换模板数据。支持 UTF-8 CSV 三表或整套 JSON；不支持直接读取 .xlsx。所有数据列必填，数值不带单位、不填公式或 NA；δ 值为 ‰，标准差同单位，n 为整数。每套数据最多 2MB。</p>
    <div class="template-actions">
      <button type="button" class="button secondary" data-template="mixture">混合样本 CSV</button>
      <button type="button" class="button secondary" data-template="sources">来源端元 CSV</button>
      <button type="button" class="button secondary" data-template="discrimination">分馏校正 CSV</button>
      <button type="button" class="button secondary" data-template="json">整套 JSON 模板</button>
    </div>
    <div class="import-files">
      ${Object.entries(sheetNames).map(([k, label]) => `<label>${label} CSV<input type="file" id="file-${k}" accept=".csv,text/csv" /></label>`).join('')}
    </div>
    <button id="import-csv" type="button" class="button primary">导入三张 CSV</button>
    <label class="json-import">或选择整套 JSON<input type="file" id="file-json" accept=".json,application/json" /></label>
    <p id="import-status" role="status" aria-live="polite">导入前会检查三表和来源是否一致；未通过时保留当前数据。</p>
  </dialog>

  <dialog id="guide-dialog" class="panel demo-dialog" aria-labelledby="guide-dialog-title">
    <div class="demo-heading">
      <h2 id="guide-dialog-title">填写规则与模型适用条件</h2>
      <form method="dialog"><button type="submit" class="button secondary" autofocus>关闭</button></form>
    </div>
    <div class="guide-grid">
      <div>
        <h3>混合样本</h3>
        <p><code>Sample</code> 为唯一文本样本名；各同位素列为有限数值，至少 2 个独立样本。保留字段名大小写，不填写公式、单位或缺失值。修改同位素字段后，可点击「同步三表表头」。</p>
        <h3>来源端元</h3>
        <p><code>Source</code> 唯一且区分大小写；每个同位素填写 <code>Mean</code> 与 <code>SD</code> 列（SD &gt; 0），<code>n</code> 为 2–1,000,000 整数，SD 不能用 SE 直接替代。</p>
      </div>
      <div>
        <h3>分馏校正</h3>
        <p>每个来源恰好一行，来源名称集合须与端元表相同。每个同位素填写 Mean 和 SD（SD ≥ 0）。示例全零仅为演示，真实分析须有科学依据。</p>
        <h3>适用范围与解释</h3>
        <p>基础全局模型假设样本共享一个全局来源比例，无因子、协变量或浓度依赖。比例仅按输入测量基础解释，不能自动视为水量或污染负荷占比。</p>
      </div>
      <div>
        <h3>如何阅读结果</h3>
        <p>筛查要求经典 Gelman–Rubin PSRF ≤ 1.05、ESS ≥ 400、每链至少保留 1,000 次抽样，并提示逐链 Geweke |z| &gt; 1.96 的参数。阈值不构成收敛或模型正确性的证明。</p>
        <h3>开源能力边界</h3>
        <p>本应用使用 Univer 1.5.0 开源表格编辑、工作簿快照和只读权限，不提供 .xlsx 导入/导出。JSON 下载包含真实结果与复现参数。</p>
      </div>
    </div>
  </dialog>

  ${renderLonggangDialog(escapeHtml)}
`;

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
      header: { bg: { rgb: '#eef5f3' }, cl: { rgb: '#0f6258' }, bl: 1, fs: 12 },
      body: { fs: 12, cl: { rgb: '#24292f' } },
      number: { fs: 12, cl: { rgb: '#24292f' }, n: { pattern: '0.0000' } },
    },
  };
}

function mountWorkbook(snapshot, readonly = false) {
  mountingWorkbook = true;
  try {
    if (workbook) univerAPI.disposeUnit(workbook.getId());
    workbook = univerAPI.createWorkbook(snapshot);
    if (readonly) workbook.setEditable(false);
  } finally {
    queueMicrotask(() => {
      mountingWorkbook = false;
    });
  }
}

function parkSheetOffstage() {
  const host = byId('sheet-host');
  const rect = host.getBoundingClientRect();
  if (rect.width > 100 && rect.height > 100) {
    host.style.setProperty('--sheet-last-width', `${Math.round(rect.width)}px`);
    host.style.setProperty('--sheet-last-height', `${Math.round(rect.height)}px`);
  }
  host.classList.add('is-offstage');
  host.setAttribute('inert', '');
  byId('sheet-offstage-park').appendChild(host);
}

function attachSheetToSlot(slotId) {
  const host = byId('sheet-host');
  host.classList.remove('is-offstage');
  host.removeAttribute('inert');
  byId(slotId).appendChild(host);
}

function parseIsotopesInput() {
  return byId('isotopes').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

function readTablesFromWorkbook() {
  const snapshot = sheetMode === 'input' && workbook ? workbook.save() : savedInputSnapshot;
  const isoCount = Math.max(1, parseIsotopesInput().length);
  return Object.fromEntries(
    Object.keys(sheetNames).map((key) => {
      const cellData = snapshot?.sheets?.[key]?.cellData ?? {};
      const minCols = key === 'mixture' ? 1 + isoCount : key === 'sources' ? 2 + isoCount * 2 : 1 + isoCount * 2;
      return [key, readSheetRows(cellData, minCols)];
    }),
  );
}

function collectInput() {
  return {
    isotopes: parseIsotopesInput(),
    tables: readTablesFromWorkbook(),
    config: Object.fromEntries(configKeys.map((k) => [k, byId(k).valueAsNumber])),
    datasetName: draftState.drafts[draftState.selected]?.name ?? datasetTitles[draftState.selected],
  };
}

function updateTableMetrics() {
  const iso = parseIsotopesInput();
  const tables = readTablesFromWorkbook();
  const mixCount = Math.max(0, (tables.mixture?.length ?? 1) - 1);
  const srcCount = Math.max(0, (tables.sources?.length ?? 1) - 1);
  byId('table-metrics').textContent = `${mixCount} 混合样 · ${srcCount} 来源 · ${iso.length} 同位素`;
}

function updateMcmcPreview() {
  const config = Object.fromEntries(configKeys.map((k) => [k, byId(k).value]));
  const s = computeMcmcSummary(config);
  const el = byId('mcmc-summary');
  if (!s.valid) {
    el.dataset.state = 'error';
    el.textContent = `参数无效：${s.reason}`;
  } else if (s.shortChain) {
    el.dataset.state = 'warning';
    el.textContent = `每链保留 ${s.retainedPerChain} 次 · 总保留抽样 ${s.totalRetained} 次 · R2jags 实际预热 ${s.effectiveBurn}（每链保留不足 1,000 次，仅适于流程验证）`;
  } else {
    el.dataset.state = 'ok';
    el.textContent = `每链保留 ${s.retainedPerChain} 次 · 总保留抽样 ${s.totalRetained} 次 · R2jags 实际预热 ${s.effectiveBurn}`;
  }
  updatePreflightSummary(s);
}

function updatePreflightSummary(summary) {
  const s = summary ?? computeMcmcSummary(Object.fromEntries(configKeys.map((k) => [k, byId(k).value])));
  const iso = parseIsotopesInput().join(', ') || '未填';
  const tables = readTablesFromWorkbook();
  const mixCount = Math.max(0, (tables.mixture?.length ?? 1) - 1);
  const srcCount = Math.max(0, (tables.sources?.length ?? 1) - 1);
  const dsLabel = datasetTitles[draftState.selected] ?? draftState.selected;
  const mcmcText = s.valid ? `每链保留 ${s.retainedPerChain} 次（总保留 ${s.totalRetained} 次）` : `配置待修正（${s.reason}）`;
  byId('preflight-summary').textContent = `${dsLabel} · 同位素 ${iso} · ${mixCount} 混合样 / ${srcCount} 来源 · ${mcmcText}`;
}

function clearConfigInvalid(fields) {
  const targets = fields ?? ['isotopes', ...configKeys];
  for (const f of targets) byId(f)?.removeAttribute('aria-invalid');
}

async function commitEditingCell() {
  if (sheetMode === 'input' && workbook?.isCellEditing() && !(await workbook.endEditingAsync(true))) {
    showIssues([{ sheet: 'config', row: 1, column: 1, field: 'isotopes', message: '单元格编辑尚未保存，请按 Enter 完成编辑后重试。' }]);
    return false;
  }
  return true;
}

async function switchStage(nextStage, { resultSubtab } = {}) {
  if (nextStage === activeStage && (!resultSubtab || resultSubtab === activeResultSubtab)) return true;

  const targetSub = nextStage === 'results' ? (resultSubtab ?? activeResultSubtab) : activeResultSubtab;
  const needLeaveInput =
    sheetMode === 'input' && (nextStage === 'run' || nextStage === 'results');

  if (needLeaveInput) {
    if (!(await commitEditingCell())) return false;
    await draftScheduler.flush();
    if (nextStage === 'results' && targetSub === 'sheet' && resultJob?.result) {
      savedInputSnapshot = workbook.save();
    }
  }

  // Park offstage BEFORE hiding any ancestor panel so #sheet-host never enters display:none
  if (nextStage === 'run' || (nextStage === 'results' && !(targetSub === 'sheet' && resultJob?.result))) {
    parkSheetOffstage();
  }

  activeStage = nextStage;
  if (nextStage === 'results' && resultSubtab) activeResultSubtab = resultSubtab;

  for (const st of ['config', 'run', 'results']) {
    const selected = st === activeStage;
    byId(`stage-tab-${st}`).setAttribute('aria-selected', String(selected));
    byId(`stage-tab-${st}`).tabIndex = selected ? 0 : -1;
    byId(`stage-${st}`).hidden = !selected;
  }
  if (activeStage === 'results') {
    for (const sub of ['overview', 'sheet']) {
      const sel = sub === activeResultSubtab;
      byId(`result-subtab-${sub}`).setAttribute('aria-selected', String(sel));
      byId(`result-subtab-${sub}`).tabIndex = sel ? 0 : -1;
      byId(`result-${sub}-panel`).hidden = !sel;
    }
  }

  // Attach & mount AFTER the destination panel is visible so Univer measures real dimensions
  if (activeStage === 'config') {
    attachSheetToSlot('input-sheet-slot');
    if (sheetMode === 'result' && savedInputSnapshot) {
      mountWorkbook(savedInputSnapshot, false);
      sheetMode = 'input';
    }
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  } else if (activeStage === 'results' && activeResultSubtab === 'sheet' && resultJob?.result) {
    attachSheetToSlot('result-sheet-slot');
    if (sheetMode !== 'result' || renderedResultJobId !== resultJob.id) {
      mountWorkbook(buildResultWorkbook(resultJob), true);
      renderedResultJobId = resultJob.id;
      sheetMode = 'result';
    }
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }

  return true;
}

function columnLetters(col) {
  let out = '';
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

function inferConfigField(issue) {
  if (issue.field) return issue.field;
  for (const k of configKeys) {
    if (String(issue.message ?? '').includes(k)) return k;
  }
  return 'isotopes';
}

function showIssues(issues) {
  void switchStage('config');
  clearConfigInvalid();
  const issuesEl = byId('issues');
  issuesEl.hidden = false;
  issuesEl.className = issues.length ? 'issues invalid' : 'issues valid';
  issuesEl.innerHTML = issues.length
    ? `<strong>发现 ${issues.length} 处问题，点击定位</strong><div>${issues
        .map(
          (issue, idx) =>
            `<button type="button" class="issue-item" data-issue="${idx}"><b>${escapeHtml(sheetNames[issue.sheet] ?? '模型配置')} ${
              issue.sheet === 'config' ? '' : columnLetters(issue.column) + issue.row
            }</b> ${escapeHtml(issue.message)}</button>`,
        )
        .join('')}</div>`
    : '<strong>数据格式检查通过。</strong> 提交后服务端将再次校验；结构有效不代表科学适用。';

  for (const issue of issues) {
    if (issue.sheet === 'config') {
      const field = inferConfigField(issue);
      byId(field)?.setAttribute('aria-invalid', 'true');
    }
  }

  issuesEl.querySelectorAll('[data-issue]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const issue = issues[Number(btn.dataset.issue)];
      if (issue.sheet === 'config') {
        const field = inferConfigField(issue);
        byId(field)?.focus();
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
  if (issues.length) issuesEl.querySelector('button')?.focus();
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

const draftScheduler = createDraftScheduler({
  delayMs: 350,
  onStatus(state, err) {
    if (state === 'saving') byId('draft-status').textContent = '正在保存草稿…';
    else if (state === 'saved') byId('draft-status').textContent = '草稿已保存';
    else if (state === 'error') byId('draft-status').textContent = `草稿未同步到磁盘：${err?.message ?? '网络错误'}`;
  },
  async saveFn() {
    const key = draftState.selected;
    const prev = draftState.drafts[key];
    draftState.drafts[key] = {
      isotopes: byId('isotopes').value,
      tables: readTablesFromWorkbook(),
      config: Object.fromEntries(configKeys.map((k) => [k, byId(k).value])),
      name: prev?.name,
    };
    draftState.updatedAt = Math.max(Date.now(), draftState.updatedAt + 1);
    const payload = JSON.stringify(draftState);
    try {
      localStorage.setItem(draftStorageKey, payload);
    } catch {}
    await apiJson('/api/draft', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: new Blob([payload]).size < 64 * 1024,
    });
  },
});

function applySelectedDraft() {
  const key = draftState.selected;
  const draft = draftState.drafts[key];
  clearConfigInvalid();
  sheetMode = 'input';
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
  byId('sample-badge').hidden = !Object.hasOwn(builtinExamples, key) && !draft.name?.startsWith('人工示例');
  byId('field-draft-badge').hidden = key !== 'field';
  byId('field-notice').textContent = key === 'field' ? '请核对点位和资料来源，并补全混合样、端元和分馏设置后运行。' : '';
  byId('issues').hidden = true;
  byId('submit-error').hidden = true;
  updateTableMetrics();
  updateMcmcPreview();
}

async function selectDataset(key, overrideDraft) {
  if (switchingDataset) return false;
  switchingDataset = true;
  const selectEl = byId('dataset');
  selectEl.disabled = true;
  try {
    if (!(await commitEditingCell())) return false;
    await draftScheduler.flush();
    const existing = draftState.drafts[key];
    let target = overrideDraft ?? existing;
    let notice = '';
    if (!target && key === 'field') {
      const jobs = await apiJson('/api/jobs');
      const list = Array.isArray(jobs) ? jobs : jobs.jobs ?? [];
      const previousJob = list.find((j) => j.nitrate && j.synthetic === false);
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
    await switchStage('config');
    draftState.selected = key;
    draftState.drafts[key] = target;
    applySelectedDraft();
    if (notice) byId('field-notice').textContent = notice;
    draftScheduler.markConfigDirty();
    await draftScheduler.flush();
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
  const busy = submitting || runningJob?.status === 'queued' || runningJob?.status === 'running';
  const text = busy ? '<span class="spinner" aria-hidden="true"></span> 已有任务运行中 · 查看进度' : `检查并运行模型 ${icon('arrow')}`;
  for (const id of ['run-button', 'run-from-stage2-button']) {
    const btn = byId(id);
    btn.disabled = busy;
    btn.setAttribute('aria-busy', String(Boolean(busy)));
    btn.innerHTML = text;
  }
  byId('jump-to-run-link').hidden = !busy;
  const activeCount = allJobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  byId('run-tab-dot').hidden = !runningJob;
  byId('run-tab-badge').hidden = activeCount === 0;
  if (activeCount > 0) byId('run-tab-badge').textContent = String(activeCount);
}

function formatElapsed(startedAt) {
  if (!startedAt) return '00:00';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function renderSelectedJobStatus(job) {
  if (!job) {
    byId('job-status').className = 'job-status';
    byId('job-status').innerHTML =
      '<p class="empty-jobs">尚无运行记录。在「01 数据与配置」检查数据后点击“检查并运行模型”，即可在此追踪采样进度与日志。</p>';
    return;
  }
  const errText = typeof job.error === 'object' ? job.error?.message : job.error;
  const isLive = job.status === 'queued' || job.status === 'running';
  byId('job-status').className = `job-status ${job.status}`;
  const statusDesc =
    errText ||
    (job.status === 'queued'
      ? '已进入队列，等待独立 R 进程。'
      : job.status === 'running'
        ? 'R / JAGS 正在采样。MCMC 采样阶段不虚构完成百分比。'
        : job.status === 'succeeded'
          ? `真实采样已完成，耗时 ${job.result?.elapsedSeconds ?? '—'} 秒。`
          : '模型未生成结果，请检查环境和输入。');

  const syntheticBadge = job.synthetic ? '<span class="sample-badge">人工示例 · 仅验证流程</span>' : '';
  const startedStr = job.startedAt ? new Date(job.startedAt).toLocaleString('zh-CN') : '—';
  const finishedStr = job.finishedAt ? new Date(job.finishedAt).toLocaleString('zh-CN') : '—';
  const elapsedStr = isLive && job.startedAt ? `<span id="job-elapsed" class="job-elapsed">已运行 ${formatElapsed(job.startedAt)}</span>` : '';

  byId('job-status').innerHTML = `
    <div class="job-status-head">
      <span class="${isLive ? 'spinner' : 'status-dot'}" aria-hidden="true"></span>
      <strong role="status" aria-live="polite">${statusLabels[job.status]}</strong>
      <span>${escapeHtml(job.datasetName)}</span>
      ${syntheticBadge}
      ${elapsedStr}
    </div>
    <div class="job-status-meta">
      <span>ID: <code>${escapeHtml(job.id)}</code></span>
      <span>开始: ${escapeHtml(startedStr)}</span>
      <span>结束: ${escapeHtml(finishedStr)}</span>
    </div>
    <p>${escapeHtml(statusDesc)}</p>
    <div class="job-actions-bar">
      ${job.status === 'succeeded' ? '<button id="open-result-button" type="button" class="button primary">查看结果与诊断 →</button>' : ''}
      ${['succeeded', 'failed'].includes(job.status) ? '<button id="rerun-button" type="button" class="button secondary">用本次输入重新运行</button>' : ''}
      <a id="download-selected-input" class="button secondary" href="/api/jobs/${encodeURIComponent(job.id)}/files/input.json" download="input-${escapeHtml(job.id.slice(0, 8))}.json">下载 input.json ↓</a>
      <a id="download-selected-log" class="button secondary" aria-disabled="true" hidden>下载 run.log ↓</a>
    </div>
  `;

  byId('open-result-button')?.addEventListener('click', async () => {
    await selectResultJob(job.id, true);
  });
  byId('rerun-button')?.addEventListener('click', () => {
    void submitRun(job, 'stage2');
  });
}

function updateRunningBanner() {
  const banner = byId('running-banner');
  if (runningJob && selectedJob && runningJob.id !== selectedJob.id && (runningJob.status === 'queued' || runningJob.status === 'running')) {
    banner.hidden = false;
    byId('running-banner-text').textContent = `后台任务 ${runningJob.id.slice(0, 8)} 正在采样（已用时 ${formatElapsed(runningJob.startedAt)}）`;
  } else {
    banner.hidden = true;
  }
}

function startElapsedTimer() {
  window.clearInterval(elapsedTimer);
  elapsedTimer = window.setInterval(() => {
    if (selectedJob && (selectedJob.status === 'queued' || selectedJob.status === 'running') && selectedJob.startedAt) {
      const el = byId('job-elapsed');
      if (el) el.textContent = `已运行 ${formatElapsed(selectedJob.startedAt)}`;
    }
    updateRunningBanner();
  }, 1000);
}

async function fetchJobLog(jobId) {
  try {
    const log = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}/log`);
    if (selectedJob?.id !== jobId) return;
    const pre = byId('job-log-content');
    const copyBtn = byId('copy-log-button');
    const dlLink = byId('download-selected-log');
    if (!log.exists) {
      if (lastLogJobId !== jobId || lastLogText !== '') {
        pre.textContent = '等待 Rscript 进程写入日志…';
        lastLogText = '';
        lastLogJobId = jobId;
      }
      byId('log-meta').textContent = '尚未生成日志';
      copyBtn.disabled = true;
      if (dlLink) dlLink.hidden = true;
      return;
    }

    byId('log-meta').textContent = log.truncated ? `仅显示尾部 64 KB（共 ${log.bytes} 字节）` : `${log.bytes} 字节`;
    copyBtn.disabled = false;
    if (dlLink) {
      dlLink.hidden = false;
      dlLink.href = `/api/jobs/${encodeURIComponent(jobId)}/files/run.log`;
      dlLink.download = `run-${jobId.slice(0, 8)}.log`;
      dlLink.removeAttribute('aria-disabled');
    }

    const nextText = log.text || '（日志文件为空）';
    if (lastLogJobId !== jobId || lastLogText !== nextText) {
      const isNearBottom = lastLogJobId !== jobId || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 32;
      pre.textContent = nextText;
      lastLogText = nextText;
      lastLogJobId = jobId;
      if (isNearBottom) pre.scrollTop = pre.scrollHeight;
    }
  } catch {
    // Graceful degradation if log endpoint is unavailable
  }
}

async function selectJob(id) {
  try {
    const job = await apiJson(`/api/jobs/${encodeURIComponent(id)}`);
    selectedJob = job;
    try {
      localStorage.setItem('mixsiar:last-job', id);
    } catch {}
    renderJobList();
    renderSelectedJobStatus(job);
    updateRunningBanner();
    void fetchJobLog(job.id);
    if (job.status === 'succeeded' && job.result && !resultJob) {
      setResultJob(job);
    }
  } catch (err) {
    byId('job-status').className = 'job-status failed';
    byId('job-status').textContent = `无法读取任务：${err.message}`;
  }
}

async function pollRunningJob(id) {
  window.clearTimeout(pollTimer);
  const token = ++pollToken;
  try {
    const job = await apiJson(`/api/jobs/${encodeURIComponent(id)}`);
    if (token !== pollToken) return;
    if (job.status === 'queued' || job.status === 'running') {
      runningJob = job;
      if (selectedJob?.id === job.id) {
        selectedJob = job;
        renderSelectedJobStatus(job);
        logPollTick += 1;
        if (logPollTick % 2 === 1) void fetchJobLog(job.id);
      }
      updateRunButtons();
      updateRunningBanner();
      pollTimer = window.setTimeout(() => void pollRunningJob(id), 1800);
    } else {
      runningJob = null;
      if (selectedJob?.id === job.id) {
        selectedJob = job;
        renderSelectedJobStatus(job);
        void fetchJobLog(job.id);
      }
      if (job.status === 'succeeded' && job.result) {
        setResultJob(job);
      }
      updateRunButtons();
      updateRunningBanner();
      await refreshJobList();
    }
  } catch {
    if (token !== pollToken) return;
    pollTimer = window.setTimeout(() => void pollRunningJob(id), 3000);
  }
}

function renderJobList() {
  const counts = {
    all: allJobs.length,
    active: allJobs.filter((j) => j.status === 'queued' || j.status === 'running').length,
    succeeded: allJobs.filter((j) => j.status === 'succeeded').length,
    failed: allJobs.filter((j) => j.status === 'failed').length,
  };
  const labels = { all: '全部', active: '进行中', succeeded: '成功', failed: '失败' };
  byId('job-count-badge').textContent = String(counts.all);
  byId('job-filters').querySelectorAll('[data-job-filter]').forEach((btn) => {
    const k = btn.dataset.jobFilter;
    btn.setAttribute('aria-pressed', String(jobFilter === k));
    btn.textContent = `${labels[k]} (${counts[k]})`;
  });

  const filtered = filterJobs(allJobs, jobFilter);
  const listEl = byId('job-list');
  const scrollTop = listEl.scrollTop;
  const focusedId = document.activeElement?.dataset?.id;
  listEl.innerHTML = filtered.length
    ? filtered
        .map((job) => {
          const stamp = job.finishedAt ?? job.createdAt;
          const isLive = job.status === 'queued' || job.status === 'running';
          return `<button type="button" class="job-item" data-state="${job.status}" aria-current="${job.id === selectedJob?.id}" data-id="${escapeHtml(job.id)}">
            <span>
              <b>${escapeHtml(job.datasetName)}${isLive ? ' · 运行中' : ''}</b>
              <small>${statusLabels[job.status]} · ${stamp ? new Date(stamp).toLocaleString('zh-CN') : job.id.slice(0, 8)}</small>
            </span>
            <span class="job-arrow">${icon('chevron')}</span>
          </button>`;
        })
        .join('')
    : '<p class="empty-jobs">当前筛选下无运行记录</p>';
  listEl.scrollTop = scrollTop;
  listEl.querySelectorAll('[data-id]').forEach((btn) => {
    btn.addEventListener('click', () => void selectJob(btn.dataset.id));
    if (btn.dataset.id === focusedId) btn.focus({ preventScroll: true });
  });
}

function setResultJob(job) {
  resultJob = job;
  const dot = byId('results-tab-dot');
  const sr = byId('results-tab-sr');
  if (job?.result) {
    dot.hidden = false;
    const isReview = job.result.convergence?.status === 'needs_review' || (job.result.convergence?.warnings?.length ?? 0) > 0;
    dot.className = `status-dot ${isReview ? 'needs_review' : 'passed'}`;
    if (sr) sr.textContent = isReview ? '（需复核）' : '（筛查通过）';
  } else {
    dot.hidden = true;
    if (sr) sr.textContent = '';
  }
  renderResultsStage();
}

async function selectResultJob(jobId, openStage = false) {
  const job = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  if (job.status === 'succeeded' && job.result) {
    setResultJob(job);
    if (openStage) await switchStage('results', { resultSubtab: 'overview' });
  }
}

function renderResultsStage() {
  const succeeded = allJobs.filter((j) => j.status === 'succeeded');
  if (!resultJob && succeeded.length === 0) {
    byId('results-empty').hidden = false;
    byId('results-content').hidden = true;
    return;
  }
  byId('results-empty').hidden = true;
  byId('results-content').hidden = false;

  const selectEl = byId('result-job-select');
  selectEl.innerHTML = succeeded
    .map((j) => `<option value="${escapeHtml(j.id)}">${escapeHtml(j.datasetName)} (${escapeHtml(j.id.slice(0, 8))})</option>`)
    .join('');
  if (resultJob) selectEl.value = resultJob.id;

  if (!resultJob?.result) return;
  byId('result-dataset').textContent = `任务 ${resultJob.id.slice(0, 8)}`;
  byId('result-sample-badge').hidden = !resultJob.synthetic;
  byId('input-download').href = `/api/jobs/${encodeURIComponent(resultJob.id)}/files/input.json`;
  byId('result-overview-panel').innerHTML = renderResultOverviewHtml(resultJob, diagFilter, escapeHtml);

  byId('result-overview-panel').querySelectorAll('[data-diag-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      diagFilter = btn.dataset.diagFilter;
      byId('result-overview-panel').querySelectorAll('[data-diag-filter]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.diagFilter === diagFilter));
      });
      byId('diagnostics-table-wrap').innerHTML = renderDiagnosticsTable(
        resultJob.result.diagnostics,
        resultJob.result.summary,
        diagFilter,
        escapeHtml,
      );
    });
  });

  if (activeStage === 'results' && activeResultSubtab === 'sheet' && renderedResultJobId !== resultJob.id) {
    mountWorkbook(buildResultWorkbook(resultJob), true);
    renderedResultJobId = resultJob.id;
  }
}

async function refreshJobList() {
  try {
    const raw = await apiJson('/api/jobs');
    allJobs = Array.isArray(raw) ? raw : raw.jobs ?? [];
    const active = allJobs.find((j) => j.status === 'queued' || j.status === 'running');
    if (active && (!runningJob || runningJob.id !== active.id)) {
      runningJob = active;
      void pollRunningJob(active.id);
    }
    renderJobList();
    updateRunButtons();
    if (!resultJob) {
      const latestSucceeded = allJobs.find((j) => j.status === 'succeeded');
      if (latestSucceeded) void selectResultJob(latestSucceeded.id, false);
      else renderResultsStage();
    } else {
      renderResultsStage();
    }
  } catch (err) {
    byId('job-list').innerHTML = `<p class="empty-jobs">无法加载记录：${escapeHtml(err.message)}</p>`;
  }
}

async function submitRun(rerunJob = null, source = 'stage1') {
  if (submitting || runningJob?.status === 'queued' || runningJob?.status === 'running') return;
  submitting = true;
  byId('submit-error').hidden = true;
  byId('stage2-submit-error').hidden = true;
  updateRunButtons();
  try {
    if (!rerunJob && !(await commitEditingCell())) return;
    const payloadObj = rerunJob
      ? { ...(await apiJson(`/api/jobs/${encodeURIComponent(rerunJob.id)}/input`)), datasetName: rerunJob.datasetName }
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
    runningJob = created;
    selectedJob = created;
    await switchStage('run');
    renderSelectedJobStatus(created);
    void fetchJobLog(created.id);
    void pollRunningJob(created.id);
    void refreshJobList();
  } catch (err) {
    if (!rerunJob && err.issues?.length) {
      showIssues(err.issues);
    } else {
      const errEl = byId(source === 'stage2' ? 'stage2-submit-error' : 'submit-error');
      errEl.textContent = `提交失败：${err.message}`;
      errEl.hidden = false;
    }
  } finally {
    submitting = false;
    updateRunButtons();
  }
}

async function refreshHealth() {
  const pill = byId('env-pill');
  const textEl = byId('env-pill-text');
  try {
    const res = await apiJson('/api/health');
    const rt = res.runtime ?? res.environment ?? res;
    const versions = rt.runtime ?? rt;
    const rVer = String(versions.R ?? '').match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? String(versions.R ?? '');
    const text = versions.MixSIAR
      ? `R ${rVer} · MixSIAR ${versions.MixSIAR}`.replace(/^R  · /, '')
      : rt.ok === false
        ? '运行环境未就绪'
        : '后端已连接';
    textEl.textContent = text;
    pill.dataset.state = rt.ok === false ? 'error' : versions.MixSIAR ? 'ready' : 'pending';
    pill.title = desktopApp ? `${JSON.stringify(versions)}（点击打开环境设置）` : JSON.stringify(versions);
  } catch (err) {
    pill.dataset.state = 'error';
    textEl.textContent = '后端未连接';
    pill.title = err.message;
  }
}

/* Event wiring */
byId('stage-tab-config').addEventListener('click', () => void switchStage('config'));
byId('stage-tab-run').addEventListener('click', () => void switchStage('run'));
byId('stage-tab-results').addEventListener('click', () => void switchStage('results'));
byId('stage-tab-config').parentElement.addEventListener('keydown', async (ev) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
  ev.preventDefault();
  const next = nextTabId(['config', 'run', 'results'], activeStage, ev.key);
  if (await switchStage(next)) byId(`stage-tab-${activeStage}`).focus();
});

byId('result-subtab-overview').addEventListener('click', () => void switchStage('results', { resultSubtab: 'overview' }));
byId('result-subtab-sheet').addEventListener('click', () => void switchStage('results', { resultSubtab: 'sheet' }));
byId('result-subtab-overview').parentElement.addEventListener('keydown', async (ev) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
  ev.preventDefault();
  const next = nextTabId(['overview', 'sheet'], activeResultSubtab, ev.key);
  if (await switchStage('results', { resultSubtab: next })) byId(`result-subtab-${activeResultSubtab}`).focus();
});

byId('result-job-select').addEventListener('change', (ev) => void selectResultJob(ev.target.value, false));
byId('empty-to-config').addEventListener('click', () => void switchStage('config'));
byId('empty-to-run').addEventListener('click', () => void switchStage('run'));
byId('back-to-config-button').addEventListener('click', () => void switchStage('config'));
byId('jump-to-run-link').addEventListener('click', () => void switchStage('run'));
byId('switch-to-running-button').addEventListener('click', () => {
  if (runningJob) void selectJob(runningJob.id);
});

byId('job-filters').querySelectorAll('[data-job-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    jobFilter = btn.dataset.jobFilter;
    renderJobList();
  });
});

byId('copy-log-button').addEventListener('click', async () => {
  if (!lastLogText) return;
  try {
    await navigator.clipboard.writeText(lastLogText);
    const btn = byId('copy-log-button');
    btn.textContent = '已复制';
    setTimeout(() => {
      btn.textContent = '复制日志';
    }, 1500);
  } catch {}
});

byId('sync-headers-button').addEventListener('click', async () => {
  const isotopes = parseIsotopesInput();
  if (
    isotopes.length < 1 ||
    isotopes.length > 4 ||
    isotopes.some((s) => !/^d[A-Za-z0-9]+$/.test(s)) ||
    new Set(isotopes).size !== isotopes.length
  ) {
    showIssues([
      {
        sheet: 'config',
        row: 1,
        column: 1,
        field: 'isotopes',
        message: '同位素须为 1–4 个不同的 d 开头英文字母/数字字段，例如 d13C, d15N。',
      },
    ]);
    return;
  }
  if (!(await commitEditingCell())) return;
  const currentTables = readTablesFromWorkbook();
  const prevIsoCount = Math.max(0, (currentTables.mixture?.[0]?.length ?? 1) - 1);
  const shrinkNote =
    isotopes.length < prevIsoCount ? '同位素数量减少，超出新列宽的旧表头尾列将被清空；' : '';
  if (!window.confirm(`${shrinkNote}确认将三张工作表的第 1 行表头同步为 [${isotopes.join(', ')}] 并保留已有数据行？`)) {
    return;
  }
  const nextTables = syncTableHeaders(currentTables, isotopes);
  clearConfigInvalid(['isotopes']);
  mountWorkbook(buildWorkbookSnapshot('mixsiar-input', nextTables, sheetNames));
  updateTableMetrics();
  updateMcmcPreview();
  draftScheduler.markTablesDirty();
  await draftScheduler.flush();
});

byId('dataset').addEventListener('change', () => void selectDataset(byId('dataset').value));
byId('validate-button').addEventListener('click', async () => {
  if (await commitEditingCell()) {
    await draftScheduler.flush();
    showIssues(validate(collectInput()));
  }
});
byId('run-button').addEventListener('click', () => void submitRun(null, 'stage1'));
byId('run-from-stage2-button').addEventListener('click', () => void submitRun(null, 'stage2'));
byId('refresh-button').addEventListener('click', () => {
  void refreshJobList();
  void refreshHealth();
  if (selectedJob) void selectJob(selectedJob.id);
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
  clearConfigInvalid(configKeys);
  updateMcmcPreview();
  draftScheduler.markConfigDirty();
});

for (const k of configKeys) {
  byId(k).addEventListener('input', () => {
    byId('preset').value = 'custom';
    clearConfigInvalid([k]);
    updateMcmcPreview();
    draftScheduler.markConfigDirty();
  });
}

byId('isotopes').addEventListener('input', () => {
  clearConfigInvalid(['isotopes']);
  updateTableMetrics();
  updatePreflightSummary();
  draftScheduler.markConfigDirty();
});

univerAPI.addEvent(univerAPI.Event.SheetValueChanged, () => {
  if (mountingWorkbook || sheetMode !== 'input') return;
  updateTableMetrics();
  updatePreflightSummary();
  draftScheduler.markTablesDirty();
});

byId('download-button').addEventListener('click', () => {
  if (!resultJob?.result) return;
  const blob = new Blob([JSON.stringify({ taskId: resultJob.id, datasetName: resultJob.datasetName, ...resultJob.result }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `mixsiar-${resultJob.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

/* Dialogs */
function openDialog(dialogId, triggerEl) {
  lastDialogTrigger = triggerEl ?? document.activeElement;
  byId(dialogId).showModal();
}

byId('import-open-button').addEventListener('click', (e) => openDialog('import-dialog', e.currentTarget));
byId('guide-button').addEventListener('click', (e) => openDialog('guide-dialog', e.currentTarget));
byId('longgang-demo-button').addEventListener('click', (e) => openDialog('longgang-demo', e.currentTarget));

for (const id of ['import-dialog', 'guide-dialog', 'longgang-demo']) {
  byId(id).addEventListener('close', () => {
    if (id === 'import-dialog') {
      for (const fid of ['file-mixture', 'file-sources', 'file-discrimination', 'file-json']) {
        const inp = byId(fid);
        if (inp) inp.value = '';
      }
    }
    if (lastDialogTrigger && typeof lastDialogTrigger.focus === 'function') {
      lastDialogTrigger.focus();
      lastDialogTrigger = null;
    }
  });
}

byId('load-nitrate-demo').addEventListener('click', async () => {
  const key = draftState.selected;
  const baseline = builtinExamples[key];
  const current = draftState.drafts[key];
  const modified =
    key === 'field' ||
    key === 'imported' ||
    (baseline && current && JSON.stringify(current) !== JSON.stringify(toDraftRecord(baseline)));
  if (modified && !window.confirm('当前工作表已有修改，载入人工双同位素示例将切换到硝酸盐示例，确认继续？')) {
    return;
  }
  byId('longgang-demo').close();
  await selectDataset('nitrate');
});

byId('open-nitrate-field').addEventListener('click', async () => {
  byId('longgang-demo').close();
  await selectDataset('field');
});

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

byId('import-dialog')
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
    statusEl.textContent = '导入成功。';
    lastDialogTrigger = byId('validate-button');
    byId('import-dialog').close();
    byId('draft-status').textContent = `已导入 ${datasetName}`;
    byId('field-notice').textContent = '已导入自有数据，请点击「检查数据」核对后运行。';
  } catch (err) {
    statusEl.dataset.state = 'error';
    statusEl.textContent = `导入失败：${err.message}。请按模板修正后重新选择文件；当前表格未被替换。`;
  } finally {
    importing = false;
    byId('import-csv').disabled = false;
    for (const fid of ['file-mixture', 'file-sources', 'file-discrimination', 'file-json']) {
      const inp = byId(fid);
      if (inp) inp.value = '';
    }
  }
}

byId('import-csv').addEventListener('click', () => void handleImport(false));
byId('file-json').addEventListener('change', () => {
  if (byId('file-json').files?.length) void handleImport(true);
});

if (desktopApp) {
  byId('env-pill').addEventListener('click', () => void desktopApp.openSetup());
  desktopApp.onSetupComplete((jobId) => {
    void refreshHealth();
    void refreshJobList();
    if (jobId) void selectJob(jobId);
  });
}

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
    if (localNewer) {
      draftScheduler.markConfigDirty();
      void draftScheduler.flush();
    }
  } catch (err) {
    if (localDraft) draftState = localDraft;
    byId('draft-status').textContent = `无法读取磁盘草稿：${err.message}`;
  }
  draftState.drafts[draftState.selected] ??= toDraftRecord(example);
  applySelectedDraft();
  byId('workspace-shell')?.removeAttribute('inert');
  startElapsedTimer();
  void refreshHealth();
  await refreshJobList();
  if (lastJobId) void selectJob(lastJobId);
}

void bootstrap();

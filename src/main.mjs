import { createUniver, LocaleType, zhCN, UniverSheetsCorePreset } from './univer-sheets.js';
import * as model from '../shared/model.mjs';
import { longgangFieldNotes, longgangNitrateNotes, nitrateDemo, nitrateFieldDraft } from '../shared/builtins.mjs';
import { importTables, toCsv } from '../shared/data-files.mjs';
import { renderLonggangFieldSection, renderLonggangNitrateSection } from './longgang-demo.mjs';
import { renderSafeMarkdown } from './markdown.mjs';
import { createCustomSelector } from './selector.mjs';
import {
  createDraftScheduler,
  filterJobs,
  syncTableHeaders,
  readSheetRows,
  nextTabId,
  fallbackComputeMcmcSummary,
} from './state.mjs';
import { renderResultOverviewHtml, renderDiagnosticsTable } from './results-view.mjs';

const { sheetNames, defaultConfig, example, headers, hasSyntheticLabels, validate } = model;
const computeMcmcSummary =
  typeof model.computeMcmcSummary === 'function' ? model.computeMcmcSummary : fallbackComputeMcmcSummary;

const byId = (id) => document.getElementById(id);
const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const statusLabels = { queued: '等待运行', running: '正在采样', succeeded: '运行成功', failed: '运行失败' };
const configLabels = { iterations: '每链迭代数', burn: '预热 / burn-in', thin: '抽稀间隔', chains: '链数', seed: '随机种子' };
const configKeys = Object.keys(defaultConfig);
const normalConfig = { ...defaultConfig, iterations: 100000, burn: 50000, thin: 50 };
const builtinExamples = {
  'builtin-carbon': { ...example, name: '碳氮双同位素 · 教学示例', notes: '' },
  'builtin-nitrate': { ...nitrateDemo, name: '硝酸盐双同位素 · 教学示例', notes: longgangNitrateNotes },
};
const sourceTypeLabels = {
  'builtin-carbon': '内置示例',
  'builtin-nitrate': '内置示例',
  'builtin-field': '实测草稿',
  imported: '导入',
  custom: '自定义',
};
const desktopApp = window.desktopApp;

let datasetItems = [];
let currentDataset = null;
let switchingDataset = false;
let conflictPaused = false;
let lastDatasetsSeq = -1;
let lastJobsSeq = -1;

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
let jobEpoch = 0;
let lastLogText = '';
let lastLogJobId = '';
let logPollTick = 0;
let pollTimer = 0;
let elapsedTimer = 0;
let changesTimer = 0;
let pollToken = 0;
let submitting = false;
let idempotencyKey;
let lastSubmittedPayload = '';
let lastDialogTrigger = null;

let notesMode = 'preview';
let notesDataset = null;
const notesDrafts = new Map();
let aiState = { enabled: false, enabledAt: null, token: null, mcpBridgePath: '' };
let aiDesktopInfo = null;
let renameTargetId = null;

const icons = {
  arrow: '<path d="M4 8h8M9 4l4 4-4 4"/>',
  refresh: '<path d="M13 6a5 5 0 1 0 .2 4M13 2v4H9"/>',
  chevron: '<path d="m6 3 5 5-5 5"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7v4M8 4.5v.5"/>',
  download: '<path d="M8 2.5v8M5 7.5l3 3 3-3M3 13.5h10"/>',
  trash: '<path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5v8h6v-8"/>',
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;

byId('app').innerHTML = `
  <a class="skip-link" href="#main-content">跳到工作区</a>
  <header class="topbar">
    <div class="topbar-left">
      <a class="brand" href="/" aria-label="MixSIAR 工作台首页">
        <span class="brand-mark" aria-hidden="true">δ</span>
        <span>MixSIAR <span class="brand-sub">WORKBENCH</span></span>
      </a>
      <button id="ai-button" type="button" class="ai-pill" aria-haspopup="dialog" data-state="off" title="配置 AI / MCP 接管工作台">
        <span id="ai-status-dot" class="status-dot" aria-hidden="true"></span>
        <span id="ai-button-text">AI 接管</span>
      </button>
    </div>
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
                <div id="dataset-selector-wrap" class="selector-wrap"></div>
                <button id="notes-button" type="button" class="button quiet notes-btn" aria-haspopup="dialog">
                  <span id="notes-dot" class="notes-dot" hidden aria-hidden="true"></span>
                  <span>数据说明资料</span>
                </button>
                <span id="field-draft-badge" class="field-draft-badge" hidden>实测草稿 · 待核对代表性</span>
              </div>
              <div class="button-group">
                <button id="import-open-button" type="button" class="button quiet" aria-haspopup="dialog">导入 / 模板</button>
                <button id="example-button" type="button" class="button quiet" hidden>重载示例</button>
                <button id="validate-button" type="button" class="button secondary">检查数据</button>
              </div>
            </div>
            <div id="sync-conflict-banner" class="conflict-banner" role="alert" hidden>
              <span id="sync-conflict-text">数据集已在外部更新或发生保存冲突。</span>
              <div class="conflict-banner-actions">
                <button id="conflict-reload-btn" type="button" class="button secondary">载入已保存版本</button>
                <button id="conflict-save-as-btn" type="button" class="button primary">将我的修改另存为新数据集</button>
                <button id="conflict-dismiss-btn" type="button" class="button quiet" hidden>保留本地继续编辑</button>
              </div>
            </div>
            <div id="input-note" class="input-note">
              <span class="info-icon">${icon('info')}</span>
              <p>双击单元格编辑，Enter 确认，底部切换三张工作表。<b id="field-notice"></b></p>
            </div>
            <div id="issues" class="issues" role="status" aria-live="polite" hidden></div>
            <div id="datasets-empty-panel" class="datasets-empty-panel" hidden>
              <h3>当前暂无数据集</h3>
              <p>您可以新建空白数据集、导入自有 CSV/JSON 数据，或恢复内置教学示例。</p>
              <div class="results-empty-actions">
                <button id="empty-create-dataset" type="button" class="button primary">＋ 新建空白数据集</button>
                <button id="empty-import-dataset" type="button" class="button secondary">导入自有数据</button>
                <button id="empty-restore-builtins" type="button" class="button secondary">恢复内置示例</button>
              </div>
            </div>
            <div id="input-sheet-slot" class="sheet-slot">
              <div id="sheet-host">
                <div id="sheet-container" role="region" aria-label="Univer 在线表格"></div>
              </div>
            </div>
            <div class="sheet-foot">
              <span><span class="dot" aria-hidden="true"></span><span id="table-state">直接编辑 · 先检查，再运行</span></span>
              <span id="draft-status" role="status">正在读取数据集…</span>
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
              <div id="result-job-selector-wrap" class="selector-wrap"></div>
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
    <p>先下载并替换模板数据。支持 UTF-8 CSV 三表或整套 JSON；不支持直接读取 .xlsx。导入后会创建一个独立的新数据集。</p>
    <div class="template-actions">
      <button type="button" class="button secondary" data-template="mixture">混合样本 CSV</button>
      <button type="button" class="button secondary" data-template="sources">来源端元 CSV</button>
      <button type="button" class="button secondary" data-template="discrimination">分馏校正 CSV</button>
      <button type="button" class="button secondary" data-template="json">整套 JSON 模板</button>
    </div>
    <div class="import-files">
      ${Object.entries(sheetNames).map(([k, label]) => `<label>${label} CSV<input type="file" id="file-${k}" accept=".csv,text/csv" /></label>`).join('')}
    </div>
    <button id="import-csv" type="button" class="button primary">导入为新数据集</button>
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
        <p>本应用使用 Univer 1.5.0 开源表格编辑、工作簿快照和只读权限，不提供 .xlsx 导入/导出。JSON 与 ZIP 归档包含真实结果与复现参数。</p>
      </div>
    </div>
  </dialog>

  <dialog id="notes-dialog" class="panel demo-dialog notes-dialog" aria-labelledby="notes-dialog-title">
    <div class="demo-heading">
      <h2 id="notes-dialog-title">数据说明资料</h2>
      <form method="dialog"><button type="submit" class="button secondary" autofocus>关闭</button></form>
    </div>
    <div class="notes-toolbar">
      <div class="sub-tablist" role="tablist" aria-label="资料视图">
        <button id="notes-tab-preview" type="button" class="sub-tab" role="tab" aria-selected="true">预览</button>
        <button id="notes-tab-edit" type="button" class="sub-tab" role="tab" aria-selected="false">编辑 Markdown</button>
      </div>
      <div class="notes-toolbar-actions">
        <label class="button quiet notes-upload-label">导入 .md / .txt<input type="file" id="notes-file-input" accept=".md,.txt,text/markdown,text/plain" hidden /></label>
        <button id="notes-download-btn" type="button" class="button secondary">导出 .md ↓</button>
      </div>
    </div>
    <div id="notes-preview-pane" class="notes-preview-pane">
      <div id="notes-preview-body" class="markdown-body"></div>
      <div id="notes-nitrate-extra"></div>
    </div>
    <div id="notes-edit-pane" class="notes-edit-pane" hidden>
      <label class="sr-only" for="notes-textarea">数据集说明资料 Markdown</label>
      <textarea id="notes-textarea" rows="14" placeholder="支持 # 标题、- 无序列表、1. 有序列表、**加粗** 与 \`行内代码\`…"></textarea>
      <div class="notes-edit-foot">
        <span id="notes-edit-status" class="subtle"></span>
        <button id="notes-save-btn" type="button" class="button primary">保存说明资料</button>
      </div>
    </div>
  </dialog>

  <dialog id="ai-dialog" class="panel demo-dialog ai-dialog" aria-labelledby="ai-dialog-title">
    <div class="demo-heading">
      <h2 id="ai-dialog-title">AI 接管与 MCP 桥接</h2>
      <form method="dialog"><button type="submit" class="button secondary" autofocus>关闭</button></form>
    </div>
    <p class="subtle">开启后将生成仅限本机 <code>127.0.0.1</code> 访问的临时 AI Bearer Token，并可通过标准 MCP <code>2025-11-25</code> stdio 桥接连接外部 AI Agent。</p>
    <div class="ai-status-card">
      <div class="ai-status-row">
        <div>
          <span id="ai-modal-badge" class="status-badge">未启用</span>
          <span id="ai-modal-origin" class="subtle"></span>
        </div>
        <div class="ai-status-actions">
          <button id="ai-toggle-btn" type="button" class="button primary">开启 AI 接管</button>
          <button id="ai-rotate-btn" type="button" class="button secondary" hidden>刷新 Token</button>
        </div>
      </div>
      <div id="ai-token-row" class="ai-token-row" hidden>
        <span class="subtle">Bearer Token：</span>
        <code id="ai-token-value"></code>
        <button id="ai-copy-token-btn" type="button" class="button quiet">复制 Token</button>
      </div>
    </div>
    <div class="ai-section">
      <div class="ai-section-head">
        <h3>MCP 配置 JSON（可直接写入客户端 mcpServers）</h3>
        <button id="ai-copy-mcp-btn" type="button" class="button secondary">一键复制 MCP 配置 JSON</button>
      </div>
      <label for="ai-mcp-transport">连接方式</label>
      <select id="ai-mcp-transport">
        <option value="http">Streamable HTTP</option>
        <option value="stdio">Node stdio</option>
      </select>
      <pre id="ai-mcp-config" class="ai-code-block"></pre>
    </div>
    <div class="ai-section">
      <div class="ai-section-head">
        <h3>Agent 提示词（Prompt）</h3>
        <button id="ai-copy-prompt-btn" type="button" class="button secondary">一键复制 Agent 提示词</button>
      </div>
      <pre id="ai-agent-prompt" class="ai-code-block"></pre>
    </div>
    <p id="ai-copy-feedback" class="subtle" role="status"></p>
  </dialog>

  <dialog id="rename-dialog" class="panel demo-dialog compact-dialog" aria-labelledby="rename-dialog-title">
    <div class="demo-heading">
      <h2 id="rename-dialog-title">重命名数据集</h2>
      <form method="dialog"><button type="submit" class="button secondary">取消</button></form>
    </div>
    <form id="rename-form" class="compact-form">
      <label class="field">数据集名称<input id="rename-input" required maxlength="200" /></label>
      <div class="compact-form-actions">
        <button type="submit" class="button primary">确认重命名</button>
      </div>
    </form>
  </dialog>

  <dialog id="new-dataset-dialog" class="panel demo-dialog compact-dialog" aria-labelledby="new-dataset-dialog-title">
    <div class="demo-heading">
      <h2 id="new-dataset-dialog-title">新建空白数据集</h2>
      <form method="dialog"><button type="submit" class="button secondary">取消</button></form>
    </div>
    <form id="new-dataset-form" class="compact-form">
      <label class="field">数据集名称<input id="new-dataset-name" required maxlength="200" value="新建数据集" /></label>
      <label class="field">同位素字段名（逗号分隔）<input id="new-dataset-isotopes" required value="d13C, d15N" /></label>
      <div class="compact-form-actions">
        <button type="submit" class="button primary">创建数据集</button>
      </div>
    </form>
  </dialog>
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

const datasetSelector = createCustomSelector({
  container: byId('dataset-selector-wrap'),
  triggerId: 'dataset',
  ariaLabel: '选择数据集',
  emptyText: '暂无数据集',
  searchPlaceholder: '搜索数据集名称…',
  escapeHtml,
  onSelect: (id) => void selectDataset(id),
  getRowActions: (item) => [
    { label: '重命名', onClick: () => openRenameDialog(item) },
    { label: '复制数据集', onClick: () => void duplicateDataset(item.id) },
    { label: '删除数据集', danger: true, onClick: () => void deleteDataset(item.id) },
  ],
  getFooterActions: () => [
    { label: '＋ 新建空白数据集', onClick: () => openNewDatasetDialog() },
    { label: '恢复内置示例', onClick: () => void restoreBuiltins() },
  ],
});

const resultJobSelector = createCustomSelector({
  container: byId('result-job-selector-wrap'),
  triggerId: 'result-job-select',
  ariaLabel: '选择已完成任务',
  emptyText: '暂无成功任务',
  searchPlaceholder: '搜索数据集、时间或短 ID…',
  escapeHtml,
  onSelect: (id) => void selectResultJob(id, false),
  getRowActions: (item) => [
    { label: '复制本次输入为新数据集', onClick: () => void copyJobInputAsDataset(item.id) },
    { label: '删除运行记录', danger: true, onClick: () => void deleteJob(item.id) },
  ],
});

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
  if (!currentDataset) {
    return { mixture: [['Sample']], sources: [['Source', 'n']], discrimination: [['Source']] };
  }
  const snapshot = savedInputSnapshot ?? (sheetMode === 'input' ? workbook?.save() : null);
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
    datasetId: currentDataset?.id,
    datasetName: currentDataset?.name,
    notes: currentDataset?.notes ?? '',
  };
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
  if (!currentDataset) {
    byId('preflight-summary').textContent = '当前未选择数据集，请先在「01 数据与配置」新建或恢复示例。';
    return;
  }
  const s = summary ?? computeMcmcSummary(Object.fromEntries(configKeys.map((k) => [k, byId(k).value])));
  const iso = parseIsotopesInput().join(', ') || '未填';
  const tables = readTablesFromWorkbook();
  const mixCount = Math.max(0, (tables.mixture?.length ?? 1) - 1);
  const srcCount = Math.max(0, (tables.sources?.length ?? 1) - 1);
  const mcmcText = s.valid ? `每链保留 ${s.retainedPerChain} 次（总保留 ${s.totalRetained} 次）` : `配置待修正（${s.reason}）`;
  byId('preflight-summary').textContent = `${currentDataset.name} · 同位素 ${iso} · ${mixCount} 混合样 / ${srcCount} 来源 · ${mcmcText}`;
}

function clearConfigInvalid(fields) {
  const targets = fields ?? ['isotopes', ...configKeys];
  for (const f of targets) byId(f)?.removeAttribute('aria-invalid');
}

async function commitEditingCell() {
  if (currentDataset && sheetMode === 'input' && workbook?.isCellEditing() && !(await workbook.endEditingAsync(true))) {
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
    if (!conflictPaused) await draftScheduler.flush().catch(() => {});
    if (nextStage === 'results' && targetSub === 'sheet' && resultJob?.result && currentDataset) {
      savedInputSnapshot ??= workbook.save();
    }
  }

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

  if (activeStage === 'config') {
    if (currentDataset) {
      attachSheetToSlot('input-sheet-slot');
      if (savedInputSnapshot) {
        mountWorkbook(savedInputSnapshot, false);
        savedInputSnapshot = null;
        sheetMode = 'input';
      }
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    } else {
      parkSheetOffstage();
    }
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
    err.status = res.status;
    err.issues = data.errors;
    err.data = data;
    throw err;
  }
  return data;
}

function showConflictBanner(message, { allowDismiss = false } = {}) {
  byId('sync-conflict-text').textContent = message;
  byId('conflict-dismiss-btn').hidden = !allowDismiss;
  byId('sync-conflict-banner').hidden = false;
}

function hideConflictBanner() {
  conflictPaused = false;
  byId('sync-conflict-banner').hidden = true;
}

function hasUnsavedEdits() {
  const stats = draftScheduler.getStats();
  return stats.tablesDirty || stats.configDirty || stats.inFlight || notesDrafts.has(currentDataset?.id) ||
    Boolean(sheetMode === 'input' && workbook?.isCellEditing());
}

async function syncSeq(kind = 'all') {
  const changes = await apiJson('/api/changes').catch(() => null);
  if (!changes) return;
  if (kind === 'all' || kind === 'datasets') lastDatasetsSeq = Math.max(lastDatasetsSeq, changes.datasetsSeq);
  if (kind === 'all' || kind === 'jobs') lastJobsSeq = Math.max(lastJobsSeq, changes.jobsSeq);
}

const draftScheduler = createDraftScheduler({
  delayMs: 350,
  onStatus(state, err) {
    if (state === 'saving') byId('draft-status').textContent = '正在保存…';
    else if (state === 'saved') byId('draft-status').textContent = '已自动保存';
    else if (state === 'error') {
      if (err?.status === 409) byId('draft-status').textContent = '保存冲突：请处理外部修改';
      else byId('draft-status').textContent = `未同步到磁盘：${err?.message ?? '网络错误'}`;
    }
  },
  async saveFn() {
    if (!currentDataset || conflictPaused) return;
    const payload = {
      expectedRevision: currentDataset.revision,
      isotopes: parseIsotopesInput(),
      tables: readTablesFromWorkbook(),
      config: Object.fromEntries(configKeys.map((k) => [k, byId(k).value])),
    };
    try {
      const updated = await apiJson(`/api/datasets/${encodeURIComponent(currentDataset.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      currentDataset = updated;
      updateDatasetItemInList(updated);
      updateDatasetSelectorUi();
      await syncSeq('datasets');
    } catch (err) {
      if (err.status === 409) {
        conflictPaused = true;
        showConflictBanner(`保存冲突：数据集「${currentDataset.name}」已被外部修改（服务端版本 v${err.data?.currentRevision ?? '?'}），您的本地编辑已保留。`);
      }
      throw err;
    }
  },
});

function updateDatasetItemInList(ds) {
  const summary = {
    id: ds.id,
    name: ds.name,
    sourceType: ds.sourceType,
    isotopes: [...ds.isotopes],
    revision: ds.revision,
    createdAt: ds.createdAt,
    updatedAt: ds.updatedAt,
    hasNotes: Boolean(ds.notes && ds.notes.trim().length > 0),
  };
  const idx = datasetItems.findIndex((i) => i.id === ds.id);
  if (idx >= 0) datasetItems[idx] = summary;
  else datasetItems.unshift(summary);
}

function updateDatasetSelectorUi() {
  const selectorItems = datasetItems.map((item) => ({
    id: item.id,
    label: item.name,
    badge: sourceTypeLabels[item.sourceType] ?? '',
    subtitle: `${item.isotopes.join(', ') || '未设同位素'} · v${item.revision}${item.hasNotes ? ' · 含资料' : ''}`,
    searchText: `${item.id} ${item.sourceType}`,
  }));
  datasetSelector.setItems(selectorItems, currentDataset?.id ?? null);
}

function setConfigControlsDisabled(disabled) {
  byId('isotopes').disabled = disabled;
  byId('preset').disabled = disabled;
  byId('sync-headers-button').disabled = disabled;
  byId('validate-button').disabled = disabled;
  byId('notes-button').disabled = disabled;
  for (const k of configKeys) byId(k).disabled = disabled;
}

function applyCurrentDataset() {
  hideConflictBanner();
  clearConfigInvalid();
  updateDatasetSelectorUi();

  if (!currentDataset) {
    savedInputSnapshot = null;
    byId('datasets-empty-panel').hidden = false;
    byId('input-sheet-slot').hidden = true;
    if (activeStage === 'config') parkSheetOffstage();
    byId('example-button').hidden = true;
    byId('field-draft-badge').hidden = true;
    byId('notes-dot').hidden = true;
    byId('field-notice').textContent = '';
    byId('issues').hidden = true;
    byId('submit-error').hidden = true;
    byId('draft-status').textContent = '暂无数据集';
    setConfigControlsDisabled(true);
    updateMcmcPreview();
    updateRunButtons();
    return;
  }

  setConfigControlsDisabled(false);
  byId('datasets-empty-panel').hidden = true;
  byId('input-sheet-slot').hidden = false;
  const inputSnapshot = buildWorkbookSnapshot('mixsiar-input', currentDataset.tables, sheetNames);
  if (activeStage === 'config') {
    attachSheetToSlot('input-sheet-slot');
    sheetMode = 'input';
    mountWorkbook(inputSnapshot);
    savedInputSnapshot = null;
  } else {
    savedInputSnapshot = inputSnapshot;
  }
  byId('isotopes').value = (currentDataset.isotopes ?? []).join(', ');
  for (const k of configKeys) byId(k).value = String(currentDataset.config?.[k] ?? defaultConfig[k]);
  const matches = (preset) => configKeys.every((k) => String(preset[k]) === String(currentDataset.config?.[k] ?? ''));
  byId('preset').value = matches(defaultConfig) ? 'short' : matches(normalConfig) ? 'normal' : 'custom';

  const isBuiltinExample = currentDataset.sourceType === 'builtin-carbon' || currentDataset.sourceType === 'builtin-nitrate';
  byId('example-button').hidden = !isBuiltinExample;
  byId('field-draft-badge').hidden = currentDataset.sourceType !== 'builtin-field';
  byId('notes-dot').hidden = !(currentDataset.notes && currentDataset.notes.trim().length > 0);
  byId('field-notice').textContent =
    currentDataset.sourceType === 'builtin-field' ? '请录入实测混合样，核对采样点位、端元和分馏设置后运行。' : '';
  byId('issues').hidden = true;
  byId('submit-error').hidden = true;
  byId('draft-status').textContent = `已加载 · v${currentDataset.revision}`;
  updateMcmcPreview();
  updateRunButtons();
}

async function loadDatasetById(id, { switchToConfig = false } = {}) {
  if (!id) {
    currentDataset = null;
    applyCurrentDataset();
    return;
  }
  const ds = await apiJson(`/api/datasets/${encodeURIComponent(id)}`);
  currentDataset = ds;
  updateDatasetItemInList(ds);
  if (switchToConfig) await switchStage('config');
  applyCurrentDataset();
}

async function selectDataset(id) {
  if (switchingDataset || !id) return false;
  if (id === currentDataset?.id) return true;
  switchingDataset = true;
  datasetSelector.setDisabled(true);
  try {
    if (!(await commitEditingCell())) return false;
    if (!conflictPaused) await draftScheduler.flush();
    await apiJson('/api/datasets/selected', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    await loadDatasetById(id, { switchToConfig: true });
    await syncSeq('datasets');
    return true;
  } catch (err) {
    byId('draft-status').textContent = `无法切换数据集：${err.message}`;
    return false;
  } finally {
    datasetSelector.setDisabled(false);
    switchingDataset = false;
  }
}

async function refreshDatasetList({ reloadCurrent = false, ifChanged = false } = {}) {
  const res = await apiJson('/api/datasets');
  datasetItems = res.items ?? [];
  if (Number.isInteger(res.datasetsSeq)) lastDatasetsSeq = res.datasetsSeq;
  updateDatasetSelectorUi();
  if (!reloadCurrent) return;
  if (ifChanged) {
    const selected = datasetItems.find(item => item.id === res.selectedId);
    if (selected?.id === currentDataset?.id && selected?.revision === currentDataset?.revision) return;
    if (conflictPaused) return;
    if (hasUnsavedEdits()) {
      showConflictBanner('检测到当前数据集在外部发生变更，您当前有未保存编辑。', { allowDismiss: true });
      return;
    }
  }
  await loadDatasetById(res.selectedId);
}

function openRenameDialog(item) {
  renameTargetId = item.id;
  byId('rename-input').value = item.label;
  openDialog('rename-dialog', byId('dataset'));
}

function openNewDatasetDialog() {
  byId('new-dataset-name').value = '新建数据集';
  byId('new-dataset-isotopes').value = 'd13C, d15N';
  openDialog('new-dataset-dialog', byId('dataset'));
}

async function createBlankDataset(name, isotopes) {
  if (!(await commitEditingCell())) return;
  if (!conflictPaused && currentDataset) await draftScheduler.flush().catch(() => {});
  const hdrs = headers(isotopes);
  const created = await apiJson('/api/datasets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      sourceType: 'custom',
      isotopes,
      tables: {
        mixture: [hdrs.mixture, ['M01', ...isotopes.map(() => '')], ['M02', ...isotopes.map(() => '')]],
        sources: [hdrs.sources, ['SourceA', ...isotopes.flatMap(() => ['', '']), ''], ['SourceB', ...isotopes.flatMap(() => ['', '']), '']],
        discrimination: [hdrs.discrimination, ['SourceA', ...isotopes.flatMap(() => ['0', '0'])], ['SourceB', ...isotopes.flatMap(() => ['0', '0'])]],
      },
      config: { ...defaultConfig },
      notes: '',
      select: true,
    }),
  });
  await refreshDatasetList({ reloadCurrent: false });
  currentDataset = created;
  await switchStage('config');
  applyCurrentDataset();
  await syncSeq('datasets');
}

async function duplicateDataset(id) {
  if (!(await commitEditingCell())) return;
  if (!conflictPaused && currentDataset?.id === id) await draftScheduler.flush().catch(() => {});
  const created = await apiJson(`/api/datasets/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ select: true }),
  });
  await refreshDatasetList({ reloadCurrent: false });
  currentDataset = created;
  await switchStage('config');
  applyCurrentDataset();
  await syncSeq('datasets');
  byId('draft-status').textContent = `已复制生成「${created.name}」`;
}

async function deleteDataset(id) {
  const item = datasetItems.find((i) => i.id === id);
  if (!item) return;
  if (!window.confirm(`确定永久删除数据集「${item.name}」？此操作不可撤销。`)) return;
  if (currentDataset?.id === id) {
    conflictPaused = true;
    await draftScheduler.flush().catch(() => {});
  }
  const res = await apiJson(`/api/datasets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await refreshDatasetList({ reloadCurrent: false });
  if (currentDataset?.id === id) {
    await loadDatasetById(res.selectedId);
  }
  await syncSeq('datasets');
}

async function restoreBuiltins() {
  if (!(await commitEditingCell())) return;
  if (!conflictPaused && currentDataset) await draftScheduler.flush().catch(() => {});
  const res = await apiJson('/api/datasets/restore-builtins', { method: 'POST' });
  datasetItems = res.items ?? [];
  if (!currentDataset && res.selectedId) {
    await loadDatasetById(res.selectedId);
  } else {
    updateDatasetSelectorUi();
  }
  await syncSeq('datasets');
  byId('draft-status').textContent = res.restored?.length ? `已恢复 ${res.restored.length} 个内置教学示例` : '所有内置教学示例均已存在';
}

function updateRunButtons() {
  const busy = submitting || runningJob?.status === 'queued' || runningJob?.status === 'running';
  const noDataset = !currentDataset;
  const text = busy ? '<span class="spinner" aria-hidden="true"></span> 已有任务运行中 · 查看进度' : `检查并运行模型 ${icon('arrow')}`;
  for (const id of ['run-button', 'run-from-stage2-button']) {
    const btn = byId(id);
    btn.disabled = busy || noDataset;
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
    byId('log-meta').textContent = '未选择任务';
    byId('copy-log-button').disabled = true;
    byId('job-log-content').textContent = '等待 Rscript 进程写入日志…';
    lastLogJobId = '';
    lastLogText = '';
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
      <a id="export-selected-zip" class="button secondary" href="/api/jobs/${encodeURIComponent(job.id)}/export" download="mixsiar-job-${escapeHtml(job.id.slice(0, 8))}.zip">导出 ZIP 归档 ↓</a>
      <button id="delete-selected-job" type="button" class="button secondary danger-text" ${isLive ? 'disabled' : ''}>删除记录</button>
    </div>
  `;

  byId('open-result-button')?.addEventListener('click', async () => {
    await selectResultJob(job.id, true);
  });
  byId('rerun-button')?.addEventListener('click', () => {
    void submitRun(job, 'stage2');
  });
  byId('delete-selected-job')?.addEventListener('click', () => {
    void deleteJob(job.id);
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
  const epoch = jobEpoch;
  try {
    const log = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}/log`);
    if (epoch !== jobEpoch || selectedJob?.id !== jobId) return;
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
    // Graceful degradation
  }
}

async function selectJob(id) {
  const epoch = jobEpoch;
  try {
    const job = await apiJson(`/api/jobs/${encodeURIComponent(id)}`);
    if (epoch !== jobEpoch) return;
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
    if (epoch !== jobEpoch) return;
    byId('job-status').className = 'job-status failed';
    byId('job-status').textContent = `无法读取任务：${err.message}`;
  }
}

async function pollRunningJob(id) {
  window.clearTimeout(pollTimer);
  const token = ++pollToken;
  const epoch = jobEpoch;
  try {
    const job = await apiJson(`/api/jobs/${encodeURIComponent(id)}`);
    if (token !== pollToken || epoch !== jobEpoch) return;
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
    if (token !== pollToken || epoch !== jobEpoch) return;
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
          return `<div class="job-row" data-state="${job.status}" data-current="${job.id === selectedJob?.id}">
            <button type="button" class="job-item" aria-current="${job.id === selectedJob?.id}" data-id="${escapeHtml(job.id)}">
              <span>
                <b>${escapeHtml(job.datasetName)}${isLive ? ' · 运行中' : ''}</b>
                <small>${statusLabels[job.status]} · ${stamp ? new Date(stamp).toLocaleString('zh-CN') : job.id.slice(0, 8)}</small>
              </span>
              <span class="job-arrow">${icon('chevron')}</span>
            </button>
            <div class="job-row-actions">
              <a class="icon-action-btn" href="/api/jobs/${encodeURIComponent(job.id)}/export" download="mixsiar-job-${escapeHtml(job.id.slice(0, 8))}.zip" title="导出 ZIP" aria-label="导出 ${escapeHtml(job.datasetName)} ZIP">${icon('download')}</a>
              <button type="button" class="icon-action-btn danger" data-delete-job="${escapeHtml(job.id)}" title="${isLive ? '运行中不可删除' : '删除记录'}" aria-label="删除 ${escapeHtml(job.datasetName)}" ${isLive ? 'disabled' : ''}>${icon('trash')}</button>
            </div>
          </div>`;
        })
        .join('')
    : '<p class="empty-jobs">当前筛选下无运行记录</p>';
  listEl.scrollTop = scrollTop;
  listEl.querySelectorAll('[data-id]').forEach((btn) => {
    btn.addEventListener('click', () => void selectJob(btn.dataset.id));
    if (btn.dataset.id === focusedId) btn.focus({ preventScroll: true });
  });
  listEl.querySelectorAll('[data-delete-job]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void deleteJob(btn.dataset.deleteJob);
    });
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
  const epoch = jobEpoch;
  const job = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  if (epoch !== jobEpoch) return;
  if (job.status === 'succeeded' && job.result) {
    setResultJob(job);
    if (openStage) await switchStage('results', { resultSubtab: 'overview' });
  }
}

function renderResultsStage() {
  const succeeded = allJobs.filter((j) => j.status === 'succeeded');
  const selectorItems = succeeded.map((j) => {
    const timeStr = (j.finishedAt ?? j.createdAt) ? new Date(j.finishedAt ?? j.createdAt).toLocaleString('zh-CN') : '';
    return {
      id: j.id,
      label: `${j.datasetName} · ${timeStr} · ${j.id.slice(0, 8)}`,
      subtitle: `${j.datasetName} · ${j.id.slice(0, 8)}`,
      searchText: `${j.datasetName} ${j.id} ${timeStr}`,
    };
  });
  resultJobSelector.setItems(selectorItems, resultJob?.id ?? null);

  if (!resultJob && succeeded.length === 0) {
    byId('results-empty').hidden = false;
    byId('results-content').hidden = true;
    return;
  }
  byId('results-empty').hidden = true;
  byId('results-content').hidden = false;

  if (!resultJob?.result) return;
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
    if (sheetMode === 'input' && currentDataset) savedInputSnapshot ??= workbook.save();
    attachSheetToSlot('result-sheet-slot');
    mountWorkbook(buildResultWorkbook(resultJob), true);
    renderedResultJobId = resultJob.id;
    sheetMode = 'result';
  }
}

async function copyJobInputAsDataset(jobId) {
  if (!(await commitEditingCell())) return;
  if (!conflictPaused && currentDataset) await draftScheduler.flush().catch(() => {});
  const job = allJobs.find((j) => j.id === jobId);
  const input = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}/input`);
  const baseName = input.datasetName ?? job?.datasetName ?? `任务 ${jobId.slice(0, 8)}`;
  const created = await apiJson('/api/datasets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `${baseName} (输入副本)`.slice(0, 200),
      sourceType: 'custom',
      isotopes: input.isotopes,
      tables: input.tables,
      config: input.config,
      notes: input.notes,
      select: true,
    }),
  });
  await refreshDatasetList({ reloadCurrent: false });
  currentDataset = created;
  await switchStage('config');
  applyCurrentDataset();
  await syncSeq('datasets');
  byId('draft-status').textContent = `已从任务 ${jobId.slice(0, 8)} 复制输入为新数据集`;
}

async function deleteJob(jobId) {
  const target = allJobs.find((j) => j.id === jobId) ?? (selectedJob?.id === jobId ? selectedJob : null);
  if (!target || ['queued', 'running'].includes(target.status)) return;
  if (!window.confirm(`确定删除运行记录「${target.datasetName} (${jobId.slice(0, 8)})」及其所有输出文件？`)) return;

  jobEpoch += 1;
  await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
  await syncSeq('jobs');

  allJobs = allJobs.filter((j) => j.id !== jobId);
  if (selectedJob?.id === jobId) {
    selectedJob = null;
    if (allJobs.length > 0) await selectJob(allJobs[0].id);
    else renderSelectedJobStatus(null);
  }
  if (resultJob?.id === jobId) {
    renderedResultJobId = '';
    const nextSucceeded = allJobs.find((j) => j.status === 'succeeded');
    if (nextSucceeded) {
      resultJob = null;
      await selectResultJob(nextSucceeded.id, false);
    } else {
      setResultJob(null);
      if (activeStage === 'results') await switchStage('results', { resultSubtab: 'overview' });
    }
  }
  await refreshJobList();
}

async function refreshJobList() {
  const epoch = jobEpoch;
  try {
    const raw = await apiJson('/api/jobs');
    if (epoch !== jobEpoch) return;
    allJobs = Array.isArray(raw) ? raw : raw.jobs ?? [];
    const active = allJobs.find((j) => j.status === 'queued' || j.status === 'running');
    if (active && (!runningJob || runningJob.id !== active.id)) {
      runningJob = active;
      void pollRunningJob(active.id);
    }
    if (!active) runningJob = null;

    if (selectedJob && !allJobs.some((j) => j.id === selectedJob.id)) {
      selectedJob = null;
      if (allJobs.length > 0) void selectJob(allJobs[0].id);
      else renderSelectedJobStatus(null);
    }
    if (resultJob && !allJobs.some((j) => j.id === resultJob.id)) {
      resultJob = null;
    }

    renderJobList();
    updateRunButtons();
    if (!resultJob) {
      const latestSucceeded = allJobs.find((j) => j.status === 'succeeded');
      if (latestSucceeded) void selectResultJob(latestSucceeded.id, false);
      else setResultJob(null);
    } else {
      renderResultsStage();
    }
  } catch (err) {
    byId('job-list').innerHTML = `<p class="empty-jobs">无法加载记录：${escapeHtml(err.message)}</p>`;
  }
}

async function submitRun(rerunJob = null, source = 'stage1') {
  if (submitting || runningJob?.status === 'queued' || runningJob?.status === 'running') return;
  if (!rerunJob && !currentDataset) return;
  submitting = true;
  byId('submit-error').hidden = true;
  byId('stage2-submit-error').hidden = true;
  updateRunButtons();
  try {
    if (!rerunJob && !(await commitEditingCell())) return;
    let payloadObj;
    if (rerunJob) {
      payloadObj = {
        ...(await apiJson(`/api/jobs/${encodeURIComponent(rerunJob.id)}/input`)),
        datasetName: rerunJob.datasetName,
      };
    } else {
      payloadObj = collectInput();
    }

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
    await syncSeq('jobs');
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

/* Notes Dialog */
function renderNotesPreview() {
  if (!notesDataset) return;
  const raw = byId('notes-textarea').value;
  const html = renderSafeMarkdown(raw, escapeHtml);
  byId('notes-preview-body').innerHTML = html || '<p class="empty-state">暂无数据说明资料，可切换至「编辑 Markdown」编写或导入 .md/.txt 文件。</p>';
  const extraEl = byId('notes-nitrate-extra');
  if (notesDataset.sourceType === 'builtin-nitrate') {
    extraEl.innerHTML = renderLonggangNitrateSection(escapeHtml);
    byId('open-nitrate-field')?.addEventListener('click', () => void openNitrateFieldDataset());
  } else if (notesDataset.sourceType === 'builtin-field') {
    extraEl.innerHTML = renderLonggangFieldSection(escapeHtml);
  } else {
    extraEl.innerHTML = '';
  }
}

function setNotesMode(mode) {
  notesMode = mode;
  byId('notes-tab-preview').setAttribute('aria-selected', String(mode === 'preview'));
  byId('notes-tab-edit').setAttribute('aria-selected', String(mode === 'edit'));
  byId('notes-preview-pane').hidden = mode !== 'preview';
  byId('notes-edit-pane').hidden = mode !== 'edit';
  if (mode === 'preview') renderNotesPreview();
  else byId('notes-textarea').focus();
}

function openNotesDialog(triggerEl) {
  if (!currentDataset) return;
  notesDataset = currentDataset;
  const draft = notesDrafts.get(notesDataset.id);
  byId('notes-dialog-title').textContent = `数据说明资料 · ${currentDataset.name}`;
  byId('notes-textarea').value = draft?.text ?? currentDataset.notes ?? '';
  byId('notes-edit-status').textContent = draft ? '有未保存的说明修改' : `当前版本 v${currentDataset.revision}`;
  setNotesMode('preview');
  openDialog('notes-dialog', triggerEl);
}

function updateNotesDraft(text) {
  if (!notesDataset) return;
  const previous = notesDrafts.get(notesDataset.id);
  notesDrafts.set(notesDataset.id, { text, revision: previous?.revision ?? notesDataset.revision });
}

async function saveNotes() {
  const dataset = notesDataset;
  if (!dataset) return;
  const draft = notesDrafts.get(dataset.id);
  const notes = byId('notes-textarea').value;
  byId('notes-save-btn').disabled = true;
  try {
    const updated = await apiJson(`/api/datasets/${encodeURIComponent(dataset.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: draft?.revision ?? dataset.revision, notes }),
    });
    const latestDraft = notesDrafts.get(dataset.id);
    if (latestDraft === draft) notesDrafts.delete(dataset.id);
    else if (latestDraft) latestDraft.revision = updated.revision;
    if (notesDataset?.id === dataset.id) notesDataset = updated;
    if (currentDataset?.id === dataset.id) {
      currentDataset = updated;
      byId('notes-dot').hidden = !notes.trim();
    }
    updateDatasetItemInList(updated);
    updateDatasetSelectorUi();
    byId('notes-edit-status').textContent = notesDrafts.has(dataset.id) ? '有未保存的说明修改' : `已保存 · v${updated.revision}`;
    await syncSeq('datasets');
  } catch (err) {
    if (err.status === 409) {
      if (!notesDrafts.has(dataset.id)) notesDrafts.set(dataset.id, { text: notes, revision: dataset.revision });
      if (currentDataset?.id === dataset.id) {
        conflictPaused = true;
        showConflictBanner(`保存资料冲突：数据集「${dataset.name}」已被外部修改（服务端版本 v${err.data?.currentRevision ?? '?'}），可另存或刷新。`);
      }
      byId('notes-edit-status').textContent = '保存冲突：请关闭弹窗后在顶部提示栏选择处理方式';
    } else {
      byId('notes-edit-status').textContent = `保存失败：${err.message}`;
    }
  } finally {
    byId('notes-save-btn').disabled = false;
  }
}

async function openNitrateFieldDataset() {
  byId('notes-dialog').close();
  const existingField = datasetItems.find((item) => item.sourceType === 'builtin-field');
  if (existingField) {
    await selectDataset(existingField.id);
    return;
  }
  if (!(await commitEditingCell())) return;
  if (!conflictPaused && currentDataset) await draftScheduler.flush().catch(() => {});
  const created = await apiJson('/api/datasets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '硝酸盐双同位素 · 实测填写',
      sourceType: 'builtin-field',
      isotopes: nitrateFieldDraft.isotopes,
      tables: nitrateFieldDraft.tables,
      config: nitrateFieldDraft.config,
      notes: longgangFieldNotes,
      select: true,
    }),
  });
  await refreshDatasetList({ reloadCurrent: false });
  currentDataset = created;
  await switchStage('config');
  applyCurrentDataset();
  await syncSeq('datasets');
}

/* AI Takeover Dialog */
function buildMcpConfigJson() {
  const token = aiState.token || '<开启 AI 接管或刷新 Token 后填写>';
  const origin = aiDesktopInfo?.origin || window.location.origin;
  const config = byId('ai-mcp-transport').value === 'http' ? {
    type: 'http',
    url: `${origin}/api/ai/v1/mcp`,
    headers: { Authorization: `Bearer ${token}` },
  } : {
    command: 'node',
    args: [aiDesktopInfo?.mcpBridgePath || aiState.mcpBridgePath || 'server/mcp-bridge.mjs'],
    env: {
      MIXSIAR_API_URL: origin,
      MIXSIAR_AI_TOKEN: token,
    },
  };
  return JSON.stringify({ mcpServers: { 'mixsiar-workbench': config } }, null, 2);
}

function buildAgentPromptText() {
  const origin = aiDesktopInfo?.origin || window.location.origin;
  return `你正在协助用户在本地 MixSIAR 工作台（${origin}）中管理稳定同位素数据并运行 MixSIAR 贝叶斯混合模型。

可用 MCP 工具（或等价 HTTP 接口 ${origin}/api/ai/v1/*，请求头需携带 Authorization: Bearer <MIXSIAR_AI_TOKEN>）：
1. list_datasets / get_dataset：读取数据集列表与完整三表、配置、Markdown 说明资料和 revision 版本号。
2. create_dataset：一次提交 name、isotopes、tables、config、notes 创建新数据集（设 select: true 可同步切换界面）。
3. update_dataset：必须传入当前 expectedRevision（乐观锁）；若返回 409 冲突，请重新 get_dataset 获取最新版本后再合并修改。
4. select_dataset：切换桌面界面当前选中的数据集。
5. validate_dataset：校验同位素字段、三表格式与 MCMC 参数。
6. run_model：显式传入 datasetId 启动真实 R/JAGS MixSIAR 采样。
7. list_jobs / get_job / get_job_result：轮询任务状态并读取后验贡献汇总与收敛诊断。

数据格式规范：
- isotopes：1–4 个唯一且以 d 开头的字段名，如 ["d13C", "d15N"]。
- tables.mixture：首行 ["Sample", ...isotopes]，至少 2 个混合样本行，数值有限，无公式或 NA。
- tables.sources：首行 ["Source", "Mean<iso>", "SD<iso>", ..., "n"]，至少 2 个来源，SD > 0，n 为 2–1000000 整数。
- tables.discrimination：首行 ["Source", "Mean<iso>", "SD<iso>", ...]，来源集合与 sources 一致，SD >= 0。
- config：{ iterations, burn, thin, chains, seed }，其中 burn >= ceil(iterations / 2)，chains 为 2–4，每链至少保留 10 次抽样（正式分析建议每链 >= 1000 次）。

工作流程：先 list_datasets/get_dataset 确认现有数据与 notes → create_dataset 或 update_dataset → validate_dataset → 确认通过后 run_model → 轮询 get_job 直到 succeeded → 用 get_job_result 解读后验贡献与 PSRF/ESS 收敛诊断。`;
}

function renderAiModal() {
  const badge = byId('ai-modal-badge');
  const toggleBtn = byId('ai-toggle-btn');
  const rotateBtn = byId('ai-rotate-btn');
  const tokenRow = byId('ai-token-row');
  const topBtn = byId('ai-button');

  topBtn.dataset.state = aiState.enabled ? 'on' : 'off';
  byId('ai-button-text').textContent = aiState.enabled ? 'AI 接管中' : 'AI 接管';

  if (aiState.enabled) {
    badge.className = 'status-badge passed';
    badge.textContent = '已开启';
    toggleBtn.textContent = '关闭并撤销访问';
    toggleBtn.className = 'button secondary danger-text';
    rotateBtn.hidden = false;
    tokenRow.hidden = !aiState.token;
    byId('ai-token-value').textContent = aiState.token ?? '';
  } else {
    badge.className = 'status-badge';
    badge.textContent = '未启用';
    toggleBtn.textContent = '开启 AI 接管';
    toggleBtn.className = 'button primary';
    rotateBtn.hidden = true;
    tokenRow.hidden = true;
    byId('ai-token-value').textContent = '';
  }
  byId('ai-modal-origin').textContent = `监听地址：${aiDesktopInfo?.origin || window.location.origin}`;
  byId('ai-mcp-config').textContent = buildMcpConfigJson();
  byId('ai-agent-prompt').textContent = buildAgentPromptText();
}

async function refreshAiStatus() {
  try {
    if (desktopApp?.getAiInfo && !aiDesktopInfo) {
      aiDesktopInfo = await desktopApp.getAiInfo().catch(() => null);
    }
    const status = await apiJson('/api/ai/status');
    if (status.enabled && !status.token && status.enabledAt === aiState.enabledAt) status.token = aiState.token;
    aiState = status;
    renderAiModal();
  } catch {}
}

async function copyTextWithFeedback(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    byId('ai-copy-feedback').textContent = `已复制${label}到剪贴板。`;
  } catch {
    byId('ai-copy-feedback').textContent = `自动复制失败，请手动选中${label}复制。`;
  }
}

/* Lightweight change polling (2s + window focus) */
async function checkServerChanges() {
  try {
    const res = await apiJson('/api/changes');
    if (lastDatasetsSeq !== -1 && res.datasetsSeq !== lastDatasetsSeq) {
      if (!switchingDataset) await refreshDatasetList({ reloadCurrent: true, ifChanged: true });
    } else if (lastDatasetsSeq === -1) {
      lastDatasetsSeq = res.datasetsSeq;
    }

    if (lastJobsSeq !== -1 && res.jobsSeq !== lastJobsSeq) {
      lastJobsSeq = res.jobsSeq;
      await refreshJobList();
    } else if (lastJobsSeq === -1) {
      lastJobsSeq = res.jobsSeq;
    }
  } catch {
    // Ignore transient polling failures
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

byId('empty-to-config').addEventListener('click', () => void switchStage('config'));
byId('empty-to-run').addEventListener('click', () => void switchStage('run'));
byId('back-to-config-button').addEventListener('click', () => void switchStage('config'));
byId('jump-to-run-link').addEventListener('click', () => void switchStage('run'));
byId('switch-to-running-button').addEventListener('click', () => {
  if (runningJob) void selectJob(runningJob.id);
});

byId('empty-create-dataset').addEventListener('click', () => openNewDatasetDialog());
byId('empty-import-dataset').addEventListener('click', (e) => openDialog('import-dialog', e.currentTarget));
byId('empty-restore-builtins').addEventListener('click', () => void restoreBuiltins());

byId('conflict-reload-btn').addEventListener('click', async () => {
  const datasetId = currentDataset?.id;
  try {
    await refreshDatasetList({ reloadCurrent: true });
    notesDrafts.delete(datasetId);
    byId('draft-status').textContent = '已载入服务端最新版本';
  } catch (err) {
    byId('sync-conflict-text').textContent = `无法载入服务端版本：${err.message}`;
  }
});
byId('conflict-save-as-btn').addEventListener('click', async () => {
  const dataset = currentDataset;
  if (!dataset) return;
  const button = byId('conflict-save-as-btn');
  button.disabled = true;
  try {
    const created = await apiJson('/api/datasets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `${dataset.name} (本地副本)`.slice(0, 200),
        sourceType: 'custom',
        isotopes: parseIsotopesInput(),
        tables: readTablesFromWorkbook(),
        config: Object.fromEntries(configKeys.map((k) => [k, byId(k).value])),
        notes: notesDrafts.get(dataset.id)?.text ?? dataset.notes ?? '',
        select: true,
      }),
    });
    notesDrafts.delete(dataset.id);
    currentDataset = created;
    updateDatasetItemInList(created);
    applyCurrentDataset();
    await refreshDatasetList().catch(() => {});
    byId('draft-status').textContent = `已另存为「${created.name}」`;
  } catch (err) {
    byId('sync-conflict-text').textContent = `另存失败：${err.message}`;
  } finally {
    button.disabled = false;
  }
});
byId('conflict-dismiss-btn').addEventListener('click', () => {
  byId('sync-conflict-banner').hidden = true;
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
  if (!currentDataset) return;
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
  updateMcmcPreview();
  draftScheduler.markTablesDirty();
  if (!conflictPaused) await draftScheduler.flush().catch(() => {});
});

byId('validate-button').addEventListener('click', async () => {
  if (!currentDataset) return;
  if (await commitEditingCell()) {
    if (!conflictPaused) await draftScheduler.flush().catch(() => {});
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
byId('example-button').addEventListener('click', async () => {
  if (!currentDataset) return;
  const baseline = builtinExamples[currentDataset.sourceType];
  if (!baseline) return;
  if (!window.confirm('恢复当前教学示例原始三张表、说明资料和采样参数？此数据集的修改会被替换。')) return;
  if (!(await commitEditingCell())) return;
  const updated = await apiJson(`/api/datasets/${encodeURIComponent(currentDataset.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: currentDataset.revision,
      isotopes: baseline.isotopes,
      tables: baseline.tables,
      config: baseline.config,
      notes: baseline.notes,
    }),
  });
  currentDataset = updated;
  applyCurrentDataset();
  await syncSeq('datasets');
  byId('draft-status').textContent = '已重载教学示例';
});

byId('preset').addEventListener('change', () => {
  if (!currentDataset) return;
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
    if (!currentDataset) return;
    byId('preset').value = 'custom';
    clearConfigInvalid([k]);
    updateMcmcPreview();
    draftScheduler.markConfigDirty();
  });
}

byId('isotopes').addEventListener('input', () => {
  if (!currentDataset) return;
  clearConfigInvalid(['isotopes']);
  updatePreflightSummary();
  draftScheduler.markConfigDirty();
});

univerAPI.addEvent(univerAPI.Event.SheetValueChanged, () => {
  if (mountingWorkbook || sheetMode !== 'input' || !currentDataset) return;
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
byId('notes-button').addEventListener('click', (e) => openNotesDialog(e.currentTarget));
byId('ai-button').addEventListener('click', async (e) => {
  const trigger = e.currentTarget;
  await refreshAiStatus();
  byId('ai-copy-feedback').textContent = '';
  openDialog('ai-dialog', trigger);
});

for (const id of ['import-dialog', 'guide-dialog', 'notes-dialog', 'ai-dialog', 'rename-dialog', 'new-dataset-dialog']) {
  byId(id).addEventListener('close', () => {
    if (id === 'import-dialog') {
      for (const fid of ['file-mixture', 'file-sources', 'file-discrimination', 'file-json']) {
        const inp = byId(fid);
        if (inp) inp.value = '';
      }
    }
    if (id === 'notes-dialog' && !byId(id).open) notesDataset = null;
    if (lastDialogTrigger && typeof lastDialogTrigger.focus === 'function') {
      lastDialogTrigger.focus();
      lastDialogTrigger = null;
    }
  });
}

byId('notes-tab-preview').addEventListener('click', () => setNotesMode('preview'));
byId('notes-tab-edit').addEventListener('click', () => setNotesMode('edit'));
byId('notes-textarea').addEventListener('input', (event) => {
  updateNotesDraft(event.currentTarget.value);
  byId('notes-edit-status').textContent = '有未保存的说明修改';
});
byId('notes-save-btn').addEventListener('click', () => void saveNotes());
byId('notes-file-input').addEventListener('change', async () => {
  const file = byId('notes-file-input').files?.[0];
  if (!file) return;
  const dataset = notesDataset;
  try {
    if (file.size > 512 * 1024) throw new Error('说明文件不能超过 512 KB。');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, '');
    if (!dataset || notesDataset?.id !== dataset.id) return;
    byId('notes-textarea').value = text;
    updateNotesDraft(text);
    await saveNotes();
    setNotesMode('preview');
  } catch (err) {
    byId('notes-edit-status').textContent = `导入失败：${err.message}`;
  } finally {
    byId('notes-file-input').value = '';
  }
});
byId('notes-download-btn').addEventListener('click', () => {
  if (!notesDataset) return;
  const content = byId('notes-textarea').value;
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${notesDataset.name}-说明.md`;
  a.click();
  URL.revokeObjectURL(url);
});

byId('ai-toggle-btn').addEventListener('click', async () => {
  aiState = await apiJson(aiState.enabled ? '/api/ai/disable' : '/api/ai/enable', { method: 'POST' });
  renderAiModal();
});
byId('ai-rotate-btn').addEventListener('click', async () => {
  aiState = await apiJson('/api/ai/rotate', { method: 'POST' });
  renderAiModal();
  byId('ai-copy-feedback').textContent = '已生成新的 Bearer Token，旧 Token 已立即失效。';
});
byId('ai-copy-token-btn').addEventListener('click', () => void copyTextWithFeedback(aiState.token ?? '', 'Bearer Token'));
byId('ai-mcp-transport').addEventListener('change', renderAiModal);
byId('ai-copy-mcp-btn').addEventListener('click', () => void copyTextWithFeedback(buildMcpConfigJson(), 'MCP 配置 JSON'));
byId('ai-copy-prompt-btn').addEventListener('click', () => void copyTextWithFeedback(buildAgentPromptText(), 'Agent 提示词'));

byId('rename-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const nextName = byId('rename-input').value.trim();
  if (!nextName || !renameTargetId) return;
  try {
    const target = currentDataset?.id === renameTargetId
      ? currentDataset
      : await apiJson(`/api/datasets/${encodeURIComponent(renameTargetId)}`);
    const updated = await apiJson(`/api/datasets/${encodeURIComponent(renameTargetId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: target.revision, name: nextName }),
    });
    if (currentDataset?.id === updated.id) currentDataset = updated;
    updateDatasetItemInList(updated);
    updateDatasetSelectorUi();
    updatePreflightSummary();
    await syncSeq('datasets');
    byId('rename-dialog').close();
  } catch (err) {
    window.alert(`重命名失败：${err.message}`);
  }
});

byId('new-dataset-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = byId('new-dataset-name').value.trim();
  const isotopes = byId('new-dataset-isotopes').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  if (!name || !isotopes.length || isotopes.length > 4 || isotopes.some((s) => !/^d[A-Za-z0-9]+$/.test(s))) {
    window.alert('请输入有效数据集名称和 1–4 个 d 开头同位素字段（如 d13C, d15N）。');
    return;
  }
  byId('new-dataset-dialog').close();
  await createBlankDataset(name, isotopes);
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
      parsed = importTables(files, currentDataset ? collectInput().config : { ...defaultConfig });
    }
    if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > 2 * 1024 * 1024) {
      throw new Error('整套数据超过2MB，请减少样本行数。');
    }
    const issues = validate(parsed);
    if (issues.length) {
      throw new Error(issues.map((i) => `${sheetNames[i.sheet] ?? '模型配置'} ${columnLetters(i.column)}${i.row}：${i.message}`).join('；'));
    }
    const isSynthetic = hasSyntheticLabels(parsed.tables);
    const fileName = byId(isJson ? 'file-json' : 'file-mixture').files?.[0]?.name ?? '导入数据';
    const baseName = fileName.replace(/\.(csv|json)$/i, '') || fileName;
    const datasetName = (isSynthetic ? `人工示例 · ${baseName}` : baseName).slice(0, 200);

    if (!(await commitEditingCell())) throw new Error('单元格编辑尚未完成。');
    if (!conflictPaused && currentDataset) await draftScheduler.flush().catch(() => {});

    const created = await apiJson('/api/datasets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: datasetName,
        sourceType: 'imported',
        isotopes: parsed.isotopes,
        tables: parsed.tables,
        config: parsed.config,
        notes: parsed.notes ?? '',
        select: true,
      }),
    });
    await refreshDatasetList({ reloadCurrent: false });
    currentDataset = created;
    await switchStage('config');
    applyCurrentDataset();
    await syncSeq('datasets');

    statusEl.dataset.state = 'success';
    statusEl.textContent = '导入成功。';
    lastDialogTrigger = byId('validate-button');
    byId('import-dialog').close();
    byId('draft-status').textContent = `已导入 ${datasetName}`;
    byId('field-notice').textContent = isSynthetic ? '已导入人工示例，仅用于验证流程。' : '已导入自有数据，请点击「检查数据」核对后运行。';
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

window.addEventListener('pagehide', () => {
  if (currentDataset && !conflictPaused) void draftScheduler.flush();
});

window.addEventListener('focus', () => {
  void checkServerChanges();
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
  let lastJobId = null;
  try {
    lastJobId = localStorage.getItem('mixsiar:last-job');
  } catch {}
  try {
    await refreshDatasetList({ reloadCurrent: true });
    const changes = await apiJson('/api/changes').catch(() => null);
    if (changes) {
      lastDatasetsSeq = changes.datasetsSeq;
      lastJobsSeq = changes.jobsSeq;
    }
  } catch (err) {
    byId('draft-status').textContent = `无法读取数据集：${err.message}`;
  }
  byId('workspace-shell')?.removeAttribute('inert');
  startElapsedTimer();
  void refreshHealth();
  void refreshAiStatus();
  await refreshJobList();
  if (lastJobId && allJobs.some((j) => j.id === lastJobId)) void selectJob(lastJobId);
  changesTimer = window.setInterval(() => void checkServerChanges(), 2000);
}

void bootstrap();

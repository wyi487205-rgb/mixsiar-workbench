import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDraftScheduler,
  filterJobs,
  syncTableHeaders,
  readSheetRows,
  nextTabId,
  fallbackComputeMcmcSummary,
} from '../src/state.mjs';
import {
  summarizeDiagnostics,
  groupArtifacts,
  renderPosteriorForestSvg,
  renderDiagnosticsTable,
  renderResultOverviewHtml,
} from '../src/results-view.mjs';
import { renderSafeMarkdown } from '../src/markdown.mjs';
import { filterSelectorItems, nextSelectorIndex } from '../src/selector.mjs';
import { longgangFieldNotes, longgangNitrateNotes } from '../shared/builtins.mjs';
import { renderLonggangFieldSection, renderLonggangNitrateSection } from '../src/longgang-demo.mjs';

const escapeHtml = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

test('createDraftScheduler coalesces rapid edits and serializes single-flight saves (A-03)', async () => {
  const calls = [];
  const statuses = [];
  let releaseFirst;
  const scheduler = createDraftScheduler({
    delayMs: 20,
    onStatus: (s) => statuses.push(s),
    saveFn: async (snapshot) => {
      calls.push(snapshot);
      if (calls.length === 1) {
        await new Promise((r) => {
          releaseFirst = r;
        });
      }
    },
  });

  // Rapid burst of 10 marks should coalesce into 1 scheduled save
  for (let i = 0; i < 6; i++) scheduler.markConfigDirty();
  for (let i = 0; i < 4; i++) scheduler.markTablesDirty();

  await new Promise((r) => setTimeout(r, 35));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { tablesDirty: true, configDirty: true });

  // Mark dirty while first save is in-flight, then flush
  scheduler.markTablesDirty();
  const flushPromise = scheduler.flush();
  releaseFirst();
  await flushPromise;

  const stats = scheduler.getStats();
  assert.equal(stats.configMarks, 6);
  assert.equal(stats.tableMarks, 5);
  assert.equal(stats.scheduledSaves, 2);
  assert.equal(stats.completedSaves, 2);
  assert.equal(stats.inFlight, false);
  assert.ok(statuses.includes('saving'));
  assert.ok(statuses.includes('saved'));
});

test('filterJobs handles all, active (queued|running), succeeded, and failed', () => {
  const jobs = [
    { id: '1', status: 'queued' },
    { id: '2', status: 'running' },
    { id: '3', status: 'succeeded' },
    { id: '4', status: 'failed' },
  ];
  assert.equal(filterJobs(jobs, 'all').length, 4);
  assert.deepEqual(filterJobs(jobs, 'active').map((j) => j.id), ['1', '2']);
  assert.deepEqual(filterJobs(jobs, 'succeeded').map((j) => j.id), ['3']);
  assert.deepEqual(filterJobs(jobs, 'failed').map((j) => j.id), ['4']);
});

test('syncTableHeaders shifts sources n column and clears trailing header cells (R-05)', () => {
  const twoIso = {
    mixture: [['Sample', 'd13C', 'd15N', 'staleCol'], ['M01', -22, 7]],
    sources: [
      ['Source', 'Meand13C', 'SDd13C', 'Meand15N', 'SDd15N', 'n'],
      ['Terrestrial', -28, 1.0, 3, 0.6, 20],
    ],
    discrimination: [
      ['Source', 'Meand13C', 'SDd13C', 'Meand15N', 'SDd15N'],
      ['Terrestrial', 0, 0, 0, 0],
    ],
  };

  // Shrink to 1 isotope: n (20) must move from index 5 to index 3, trailing header cleared
  const oneIso = syncTableHeaders(twoIso, ['d15N']);
  assert.deepEqual(oneIso.mixture[0], ['Sample', 'd15N']);
  assert.deepEqual(oneIso.sources[0], ['Source', 'Meand15N', 'SDd15N', 'n']);
  assert.deepEqual(oneIso.sources[1], ['Terrestrial', -28, 1.0, 20]);
  assert.deepEqual(oneIso.discrimination[0], ['Source', 'Meand15N', 'SDd15N']);

  // Expand from 1 isotope back to 2 isotopes: n (20) must shift to index 5
  const expanded = syncTableHeaders(oneIso, ['d15N', 'd18O']);
  assert.deepEqual(expanded.sources[0], ['Source', 'Meand15N', 'SDd15N', 'Meand18O', 'SDd18O', 'n']);
  assert.deepEqual(expanded.sources[1], ['Terrestrial', -28, 1.0, null, null, 20]);
});

test('readSheetRows fixes 1-isotope trailing empty columns', () => {
  const cellData = {
    0: { 0: { v: 'Sample' }, 1: { v: 'd15N' } },
    1: { 0: { v: 'M01' }, 1: { v: 7.2 } },
    2: { 0: { v: 'M02' }, 1: { v: 7.5 } },
  };
  const rows = readSheetRows(cellData, 2);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], ['Sample', 'd15N']);
  assert.deepEqual(rows[1], ['M01', 7.2]);
});

test('nextTabId wraps properly on ArrowLeft, ArrowRight, Home, and End', () => {
  const ids = ['config', 'run', 'results'];
  assert.equal(nextTabId(ids, 'config', 'ArrowLeft'), 'results');
  assert.equal(nextTabId(ids, 'results', 'ArrowRight'), 'config');
  assert.equal(nextTabId(ids, 'run', 'ArrowLeft'), 'config');
  assert.equal(nextTabId(ids, 'run', 'Home'), 'config');
  assert.equal(nextTabId(ids, 'config', 'End'), 'results');
});

test('fallbackComputeMcmcSummary enforces burn >= ceil(iterations/2) and computes retained samples', () => {
  const ok = fallbackComputeMcmcSummary({ iterations: 6000, burn: 3000, thin: 3, chains: 3, seed: 20261116 });
  assert.equal(ok.valid, true);
  assert.equal(ok.retainedPerChain, 1000);
  assert.equal(ok.totalRetained, 3000);
  assert.equal(ok.effectiveBurn, 3000);
  assert.equal(ok.shortChain, false);

  const short = fallbackComputeMcmcSummary({ iterations: 1001, burn: 501, thin: 1, chains: 2, seed: 1 });
  assert.equal(short.valid, true);
  assert.equal(short.shortChain, true);

  const badBurn = fallbackComputeMcmcSummary({ iterations: 1001, burn: 500, thin: 1, chains: 2, seed: 1 });
  assert.equal(badBurn.valid, false);
  assert.equal(badBurn.effectiveBurn, 501);
});

test('summarizeDiagnostics ignores null/NaN for extremes and flags hasNonFinite (R-06)', () => {
  const s = summarizeDiagnostics({
    diagnostics: [
      { parameter: 'p.global[1]', gelman: 1.02, ess: 850, status: 'passed' },
      { parameter: 'p.global[2]', gelman: null, ess: 600, status: 'needs_review' },
      { parameter: 'deviance', gelman: 1.08, ess: 350, status: 'needs_review' },
    ],
  });
  assert.equal(s.maxGelman, 1.08);
  assert.equal(s.maxGelmanParam, 'deviance');
  assert.equal(s.minEss, 350);
  assert.equal(s.minEssParam, 'deviance');
  assert.equal(s.hasNonFinite, true);
  assert.equal(s.passedCount, 1);
  assert.equal(s.needsReviewCount, 2);
});

test('groupArtifacts classifies plots, data, repro and names isospace PDFs dynamically', () => {
  const grouped = groupArtifacts(
    ['trace_global.pdf', 'isospace.pdf', 'isospace_1_2.pdf', 'posterior_summary.csv', 'run.log', 'unknown.tmp'],
    ['d13C', 'd15N'],
  );
  assert.equal(grouped.plots.length, 3);
  assert.match(grouped.plots[1].label, /d13C/);
  assert.match(grouped.plots[2].label, /d13C × d15N/);
  assert.equal(grouped.data.length, 1);
  assert.equal(grouped.repro.length, 1);
});

test('renderPosteriorForestSvg & renderDiagnosticsTable & renderResultOverviewHtml render safely', () => {
  const job = {
    id: 'job-12345678',
    datasetName: 'Test <script>',
    artifacts: ['posterior_summary.csv', 'run.log'],
    result: {
      sampleCount: { retainedPerChain: 1000, chains: 3, totalRetained: 3000 },
      parameters: { isotopes: ['d15N'] },
      convergence: { status: 'passed', warnings: [], note: '筛查说明文本' },
      summary: [{ source: 'Src<1>', mean: 0.5, median: 0.48, sd: 0.1, q025: 0.3, q975: 0.7 }],
      diagnostics: [
        { parameter: 'p.global[1]', isContribution: true, gelman: 1.01, gelmanUpper: 1.03, ess: 1200, geweke: [0.5, -2.1], status: 'geweke_warning' },
      ],
    },
  };

  const svgHtml = renderPosteriorForestSvg(job.result.summary, escapeHtml);
  assert.match(svgHtml, /S001 · p\.global\[1\]/);
  assert.match(svgHtml, /Src&lt;1&gt;/);
  assert.doesNotMatch(svgHtml, /<script>/);

  const diagHtml = renderDiagnosticsTable(job.result.diagnostics, job.result.summary, 'all', escapeHtml);
  assert.match(diagHtml, /⚠ -2\.10/);
  assert.match(diagHtml, /Geweke \|z\| &gt; 1\.96/);

  const overview = renderResultOverviewHtml(job, 'all', escapeHtml);
  assert.match(overview, /筛查说明文本/);
  assert.match(overview, /总保留抽样/);
  assert.match(overview, /本次任务未生成 PDF 图表文件/);

  // Real r/worker.R result.json shape: numeric sampleCount + convergence.retainedPerChain + parameters.mcmc.chains
  const realWorkerJob = {
    ...job,
    result: {
      ...job.result,
      sampleCount: 3000,
      parameters: { isotopes: ['d13C', 'd15N'], mcmc: { chainLength: 6000, burn: 3000, thin: 3, chains: 3 } },
      convergence: { status: 'needs_review', warnings: ['短链提示'], retainedPerChain: 1000, note: '经典 Gelman-Rubin 筛查说明' },
    },
  };
  const realOverview = renderResultOverviewHtml(realWorkerJob, 'all', escapeHtml);
  assert.match(realOverview, /<strong class="kpi-value">3000<\/strong>/);
  assert.match(realOverview, /每链 1000 次 × 3 链/);
  assert.match(realOverview, /经典 Gelman-Rubin 筛查说明/);
});

test('renderSafeMarkdown escapes XSS payloads and formats markdown blocks cleanly', () => {
  const md = [
    '# 标题 <script>alert(1)</script>',
    '',
    '第一段包含 **加粗**、`**代码不被加粗**` 和 <img src=x onerror=alert(1)>。',
    '换行继续。',
    '',
    '- 无序项 1',
    '- 无序项 2',
    '',
    '1. 有序项 A',
    '2. 有序项 B',
  ].join('\n');

  const html = renderSafeMarkdown(md, escapeHtml);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<h2>标题 &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h2>/);
  assert.match(html, /<strong>加粗<\/strong>/);
  assert.match(html, /<code>\*\*代码不被加粗\*\*<\/code>/);
  assert.match(html, /<br>/);
  assert.match(html, /<ul><li>无序项 1<\/li><li>无序项 2<\/li><\/ul>/);
  assert.match(html, /<ol><li>有序项 A<\/li><li>有序项 B<\/li><\/ol>/);
});

test('nitrate teaching notes describe the PRD A2 example and point to field entry', () => {
  assert.match(longgangNitrateNotes, /δ¹⁵N–NO₃⁻（AIR）.*δ¹⁸O–NO₃⁻（VSMOW）.*‰/);
  assert.match(longgangNitrateNotes, /Soil_Nitrogen[\s\S]*Manure_Sewage[\s\S]*Chemical_Fertilizer/);
  assert.match(longgangNitrateNotes, /DEMO_LG01[\s\S]*DEMO_LG06[\s\S]*流程演示用模拟值，非龙岗管网实测/);
  assert.match(longgangNitrateNotes, /Yang et al\. \(2023/);
  assert.match(longgangNitrateNotes, /硝酸盐双同位素 · 实测填写/);
});

test('nitrate field notes identify PRD A2 baseline and Longgang gaps before running', () => {
  assert.match(longgangFieldNotes, /δ¹⁵N–NO₃⁻（AIR）.*δ¹⁸O–NO₃⁻（VSMOW）.*‰/);
  assert.match(longgangFieldNotes, /珠三角 A2 三端元[\s\S]*Soil_Nitrogen[\s\S]*Manure_Sewage[\s\S]*Chemical_Fertilizer/);
  assert.match(longgangFieldNotes, /Zou et al\., 2026/);
  assert.match(longgangFieldNotes, /黄颖等，2023/);
  assert.match(longgangFieldNotes, /最少需要 2 条龙岗旱季独立配对水样/);
  assert.match(longgangFieldNotes, /工业园区情景[\s\S]*补采工业排水端元/);
  for (const notes of [longgangNitrateNotes, longgangFieldNotes]) {
    assert.match(notes, /原实测 `n = 3`[\s\S]*下限设 `4`/);
    assert.match(notes, /53\.17%[\s\S]*MCMC 抽样逐项求和/);
  }
  assert.doesNotMatch(longgangFieldNotes, /DEMO_LG01/);
});

test('nitrate teaching extras offer field entry, three PRD A2 CSVs and the data guide', () => {
  const html = renderLonggangNitrateSection(escapeHtml);
  assert.match(html, /<button id="open-nitrate-field"[^>]*>打开硝酸盐实测填写<\/button>/);
  assert.match(html, /href="[^"\n]+\/sources_A2_prd_southchina\.csv"[^>]*>珠三角 A2 端元 CSV<\/a>/);
  assert.match(html, /href="[^"\n]+\/mixture_nitrate_PRD_A2_demo\.csv"[^>]*>演示混合样 CSV<\/a>/);
  assert.match(html, /href="[^"\n]+\/discrimination_baseline_zero\.csv"[^>]*>零分馏基线 CSV<\/a>/);
  assert.match(html, /href="[^"\n]+\.md" download="硝酸盐双同位素数据来源与说明\.md">下载来源表与适用说明<\/a>/);
});

test('nitrate field extras show the PRD A2 baseline table and reference downloads', () => {
  const html = renderLonggangFieldSection(escapeHtml);
  assert.match(html, /珠三角 A2 三端元基准表与参考文件/);
  assert.match(html, /<table\b[\s\S]*<td>Soil_Nitrogen<\/td><td>0\.440000<\/td>[\s\S]*<td>Manure_Sewage<\/td><td>10\.100000<\/td>[\s\S]*<\/table>/);
  assert.match(html, /href="[^"\n]+\/sources_A2_prd_southchina\.csv"[^>]*>下载珠三角 A2 端元 CSV<\/a>/);
  assert.match(html, /href="[^"\n]+\/sources_A1_synthesized_longgang\.csv"[^>]*>下载 A1 跨区对照 CSV<\/a>/);
  assert.match(html, /href="[^"\n]+\.md" download="硝酸盐双同位素数据来源与说明\.md">下载来源表与适用说明<\/a>/);
  assert.doesNotMatch(html, /open-nitrate-field|DEMO_LG01/);
});

test('filterSelectorItems and nextSelectorIndex support search filtering and wrap-around navigation', () => {
  const items = [
    { id: '1', label: '碳氮双同位素 · 教学示例', subtitle: 'd13C, d15N · v1' },
    { id: '2', label: 'Longgang Nitrate Field', subtitle: 'd15N, d18O · v3', searchText: 'abc-1234' },
    { id: '3', label: '自定义数据集', subtitle: 'd13C · v1' },
  ];

  assert.equal(filterSelectorItems(items, '').length, 3);
  assert.deepEqual(filterSelectorItems(items, 'nitrate').map((i) => i.id), ['2']);
  assert.deepEqual(filterSelectorItems(items, 'ABC-1234').map((i) => i.id), ['2']);
  assert.deepEqual(filterSelectorItems(items, 'd13C').map((i) => i.id), ['1', '3']);

  assert.equal(nextSelectorIndex(3, 0, 'ArrowUp'), 2);
  assert.equal(nextSelectorIndex(3, 2, 'ArrowDown'), 0);
  assert.equal(nextSelectorIndex(3, -1, 'ArrowDown'), 0);
  assert.equal(nextSelectorIndex(3, 1, 'End'), 2);
  assert.equal(nextSelectorIndex(3, 2, 'Home'), 0);
  assert.equal(nextSelectorIndex(0, 0, 'ArrowDown'), -1);
});

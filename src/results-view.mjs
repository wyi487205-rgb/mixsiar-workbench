export function summarizeDiagnostics(result) {
  const diagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
  let passedCount = 0;
  let needsReviewCount = 0;
  let gewekeCount = 0;
  let hasNonFinite = false;
  let maxGelman = -Infinity;
  let maxGelmanParam = null;
  let minEss = Infinity;
  let minEssParam = null;

  for (const row of diagnostics) {
    if (row.status === 'passed') passedCount += 1;
    else if (row.status === 'geweke_warning') gewekeCount += 1;
    else needsReviewCount += 1;

    if (Number.isFinite(row.gelman)) {
      if (row.gelman > maxGelman) {
        maxGelman = row.gelman;
        maxGelmanParam = row.parameter;
      }
    } else {
      hasNonFinite = true;
    }

    if (Number.isFinite(row.ess)) {
      if (row.ess < minEss) {
        minEss = row.ess;
        minEssParam = row.parameter;
      }
    } else {
      hasNonFinite = true;
    }
  }

  return {
    monitoredParameters: diagnostics.length,
    passedCount,
    needsReviewCount,
    gewekeCount,
    maxGelman: Number.isFinite(maxGelman) ? maxGelman : null,
    maxGelmanParam,
    minEss: Number.isFinite(minEss) ? minEss : null,
    minEssParam,
    hasNonFinite,
  };
}

export function groupArtifacts(artifacts = [], isotopes = []) {
  const groups = { plots: [], data: [], repro: [] };
  const seen = new Set();
  const dataLabels = {
    'posterior_summary.csv': '后验贡献汇总 CSV',
    'diagnostics.csv': '收敛诊断表 CSV',
    'source_mapping.csv': '来源编号映射 CSV',
    'result.json': '完整结果 JSON',
    'run_parameters.json': '运行参数 JSON',
  };
  const reproLabels = {
    'input.json': '本次输入 JSON',
    'run.log': '运行日志 (run.log)',
    'model.jags': 'JAGS 模型脚本 (model.jags)',
    'sessionInfo.txt': 'R 会话环境 (sessionInfo.txt)',
    'fit.rds': 'R 拟合对象 (fit.rds)',
  };

  for (const file of artifacts) {
    if (typeof file !== 'string' || seen.has(file)) continue;
    seen.add(file);
    if (file === 'trace_global.pdf') {
      groups.plots.push({ file, label: '贡献轨迹 PDF (trace_global.pdf)' });
      continue;
    }
    if (file === 'isospace.pdf') {
      const isoName = isotopes.length ? isotopes.join(' × ') : '同位素空间';
      groups.plots.push({ file, label: `同位素空间 PDF (${isoName})` });
      continue;
    }
    const isoMatch = /^isospace_([1-4])_([1-4])\.pdf$/.exec(file);
    if (isoMatch) {
      const i1 = isotopes[Number(isoMatch[1]) - 1] ?? `同位素 ${isoMatch[1]}`;
      const i2 = isotopes[Number(isoMatch[2]) - 1] ?? `同位素 ${isoMatch[2]}`;
      groups.plots.push({ file, label: `同位素空间 PDF (${i1} × ${i2})` });
      continue;
    }
    if (Object.hasOwn(dataLabels, file)) {
      groups.data.push({ file, label: dataLabels[file] });
      continue;
    }
    if (Object.hasOwn(reproLabels, file)) {
      groups.repro.push({ file, label: reproLabels[file] });
    }
  }
  return groups;
}

const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : 'NA');
const dec = (v) => (Number.isFinite(v) ? v.toFixed(4) : 'NA');
const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export function renderPosteriorForestSvg(summary = [], escapeHtml = (v) => String(v ?? '')) {
  if (!Array.isArray(summary) || summary.length === 0) {
    return '<p class="empty-state">暂无来源后验贡献数据。</p>';
  }
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const axisTicksHtml = ticks
    .map((t) => `<span style="left:${t * 100}%">${Math.round(t * 100)}%</span>`)
    .join('');

  const rowsHtml = summary
    .map((row, idx) => {
      const pMatch = /^p\.global\[(\d+)\]$/.exec(String(row.parameter ?? ''));
      const num = pMatch ? Number(pMatch[1]) : idx + 1;
      const code = `S${String(num).padStart(3, '0')}`;
      const paramName = row.parameter || `p.global[${num}]`;
      const q025 = clamp01(row.q025);
      const q975 = clamp01(row.q975);
      const mean = clamp01(row.mean);
      const median = clamp01(row.median);

      const x0 = (q025 * 300 + 10).toFixed(2);
      const w = Math.max(2, (q975 - q025) * 300).toFixed(2);
      const xMean = (mean * 300 + 10).toFixed(2);
      const xMed = (median * 300 + 10).toFixed(2);

      const gridLines = ticks
        .map((t) => {
          const gx = (t * 300 + 10).toFixed(2);
          return `<line x1="${gx}" y1="2" x2="${gx}" y2="26" stroke="#dedfe3" stroke-width="1" stroke-dasharray="2 2"/>`;
        })
        .join('');

      const ariaDesc = `${row.source} (${code} · ${paramName})：中位数 ${pct(row.median)}，95% CI ${pct(row.q025)} 到 ${pct(row.q975)}，均值 ${dec(row.mean)}`;

      return `<div class="forest-row">
        <div class="forest-label">
          <strong class="forest-source">${escapeHtml(row.source)}</strong>
          <span class="forest-badge">${code} · ${paramName}</span>
        </div>
        <div class="forest-track">
          <svg class="forest-svg" viewBox="0 0 320 28" role="img" aria-label="${escapeHtml(ariaDesc)}">
            ${gridLines}
            <rect x="${x0}" y="8" width="${w}" height="12" rx="3" fill="#cde5e0" stroke="#0f6258" stroke-width="1.5"/>
            <line x1="${xMean}" y1="4" x2="${xMean}" y2="24" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
            <line x1="${xMean}" y1="5" x2="${xMean}" y2="23" stroke="#15171a" stroke-width="2" stroke-linecap="round"/>
            <circle cx="${xMed}" cy="14" r="5" fill="#ffffff"/>
            <circle cx="${xMed}" cy="14" r="3.5" fill="#15171a"/>
          </svg>
        </div>
        <div class="forest-readout">
          <strong>中位数 ${pct(row.median)}</strong>
          <span>95% CI ${pct(row.q025)}–${pct(row.q975)} · 均值 ${dec(row.mean)} ± ${dec(row.sd)}</span>
        </div>
      </div>`;
    })
    .join('');

  return `<div class="forest-wrap">
    <div class="forest-axis-row" aria-hidden="true">
      <span>来源端元</span>
      <div class="forest-axis">${axisTicksHtml}</div>
      <span>后验读数（% / 0–1）</span>
    </div>
    <div class="forest-list">${rowsHtml}</div>
    <p class="forest-footnote">注：各来源中位数不必相加为 1；比例仅按输入同位素测量基础解释，不能自动等同于水量或污染负荷占比。</p>
  </div>`;
}

export function renderDiagnosticsTable(diagnostics = [], summary = [], filter = 'all', escapeHtml = (v) => String(v ?? '')) {
  const rows = (Array.isArray(diagnostics) ? diagnostics : []).filter((r) => {
    if (filter === 'contribution') return Boolean(r.isContribution);
    if (filter === 'issues') return r.status !== 'passed';
    return true;
  });

  if (rows.length === 0) {
    return `<p class="empty-state">${
      filter === 'issues' ? '当前筛选下无异常或提示参数。' : '暂无参数诊断数据。'
    }</p>`;
  }

  const bodyHtml = rows
    .map((r) => {
      const pMatch = /^p\.global\[(\d+)\]$/.exec(String(r.parameter ?? ''));
      const sourceName = pMatch ? summary?.[Number(pMatch[1]) - 1]?.source : null;
      const paramCell = sourceName
        ? `<code>${escapeHtml(r.parameter)}</code> <span class="diag-source">${escapeHtml(sourceName)}</span>`
        : `<code>${escapeHtml(r.parameter)}</code>`;

      const gelmanAlert = !Number.isFinite(r.gelman) || r.gelman > 1.05;
      const gelmanStr = Number.isFinite(r.gelman) ? r.gelman.toFixed(4) : 'NA';
      const gelmanCell = gelmanAlert ? `<strong class="diag-alert">! ${gelmanStr}</strong>` : gelmanStr;

      const upperStr = Number.isFinite(r.gelmanUpper) ? r.gelmanUpper.toFixed(4) : 'NA';

      const essAlert = !Number.isFinite(r.ess) || r.ess < 400;
      const essStr = Number.isFinite(r.ess) ? String(Math.round(r.ess)) : 'NA';
      const essCell = essAlert ? `<strong class="diag-alert">! ${essStr}</strong>` : essStr;

      const gewekeArr = Array.isArray(r.geweke) ? r.geweke : [];
      const gewekeCell = gewekeArr.length
        ? gewekeArr
            .map((z) => {
              if (!Number.isFinite(z)) return '<span class="diag-muted">NA</span>';
              const str = z.toFixed(2);
              return Math.abs(z) > 1.96 ? `<strong class="diag-warn">⚠ ${str}</strong>` : str;
            })
            .join(' / ')
        : '—';

      const statusBadge =
        r.status === 'passed'
          ? '<span class="status-badge passed">通过</span>'
          : r.status === 'geweke_warning'
            ? '<span class="status-badge warning">⚠ Geweke 提示</span>'
            : '<span class="status-badge failed">! 需复核</span>';

      return `<tr class="${r.isContribution ? 'is-contrib' : ''}">
        <td>${paramCell}</td>
        <td class="num">${gelmanCell}</td>
        <td class="num">${upperStr}</td>
        <td class="num">${essCell}</td>
        <td class="num">${gewekeCell}</td>
        <td>${statusBadge}</td>
      </tr>`;
    })
    .join('');

  return `<div class="diag-table-scroll">
    <table class="diag-table">
      <thead>
        <tr>
          <th scope="col">参数</th>
          <th scope="col" class="num">经典 PSRF</th>
          <th scope="col" class="num">PSRF 97.5% 上限</th>
          <th scope="col" class="num">ESS</th>
          <th scope="col" class="num">逐链 Geweke z</th>
          <th scope="col">筛查状态</th>
        </tr>
      </thead>
      <tbody>${bodyHtml}</tbody>
    </table>
  </div>
  <p class="diag-footnote">注：逐链 Geweke |z| &gt; 1.96 为单链平稳性提示；多参数多重检验下偶发超阈不一定代表未收敛，请结合 PSRF、ESS 与轨迹图综合判断。</p>`;
}

export function renderResultOverviewHtml(job, diagFilter = 'all', escapeHtml = (v) => String(v ?? '')) {
  const res = job.result;
  const diag = summarizeDiagnostics(res);
  const warnings = Array.isArray(res.convergence?.warnings) ? res.convergence.warnings : [];
  const isReview = res.convergence?.status === 'needs_review' || warnings.length > 0;
  const noteText = res.convergence?.note ? `<p class="convergence-note">${escapeHtml(res.convergence.note)}</p>` : '';

  const bannerHtml = `<div id="result-note" class="result-note ${isReview ? 'warning' : 'passed'}">
    <strong>${isReview ? '需要复核：存在收敛或采样提示' : '筛查项通过：仍须结合同位素空间与科学假设综合判断'}</strong>
    ${warnings.length ? `<ul class="warning-list">${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : ''}
    ${noteText}
  </div>`;

  const scObj = res.sampleCount && typeof res.sampleCount === 'object' ? res.sampleCount : null;
  const chains = scObj?.chains ?? res.parameters?.mcmc?.chains ?? res.parameters?.chains ?? '—';
  const retainedPerChain = scObj?.retainedPerChain ?? res.convergence?.retainedPerChain ?? '—';
  const totalRetained =
    typeof res.sampleCount === 'number'
      ? res.sampleCount
      : scObj?.totalRetained ??
        (Number.isFinite(retainedPerChain) && Number.isFinite(chains) ? retainedPerChain * chains : '—');

  const maxGelmanStr = diag.maxGelman !== null ? diag.maxGelman.toFixed(4) : 'NA';
  const gelmanBad = diag.hasNonFinite || (diag.maxGelman !== null && diag.maxGelman > 1.05);
  const minEssStr = diag.minEss !== null ? String(Math.round(diag.minEss)) : 'NA';
  const essBad = diag.hasNonFinite || (diag.minEss !== null && diag.minEss < 400);

  const kpiHtml = `<div class="kpi-grid">
    <div class="kpi-card">
      <span class="kpi-label">总保留抽样</span>
      <strong class="kpi-value">${escapeHtml(totalRetained)}</strong>
      <span class="kpi-sub">每链 ${escapeHtml(retainedPerChain)} 次 × ${escapeHtml(chains)} 链</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">监测参数通过</span>
      <strong class="kpi-value">${diag.passedCount} / ${diag.monitoredParameters}</strong>
      <span class="kpi-sub">需复核 ${diag.needsReviewCount} · Geweke 提示 ${diag.gewekeCount}</span>
    </div>
    <div class="kpi-card ${gelmanBad ? 'is-alert' : ''}">
      <span class="kpi-label">最大经典 PSRF</span>
      <strong class="kpi-value">${gelmanBad ? '! ' : ''}${escapeHtml(maxGelmanStr)}</strong>
      <span class="kpi-sub">${escapeHtml(diag.maxGelmanParam ?? '—')} · 阈值 ≤ 1.05</span>
    </div>
    <div class="kpi-card ${essBad ? 'is-alert' : ''}">
      <span class="kpi-label">最小有效样本 ESS</span>
      <strong class="kpi-value">${essBad ? '! ' : ''}${escapeHtml(minEssStr)}</strong>
      <span class="kpi-sub">${escapeHtml(diag.minEssParam ?? '—')} · 阈值 ≥ 400</span>
    </div>
  </div>`;

  const forestHtml = `<section class="panel result-card posterior-card">
    <div class="card-head">
      <h3>后验来源贡献分布（95% 边际可信区间）</h3>
      <span class="subtle">比例 0–1 与百分比双读数</span>
    </div>
    ${renderPosteriorForestSvg(res.summary, escapeHtml)}
  </section>`;

  const filterButtons = [
    ['all', '全部参数'],
    ['contribution', '仅贡献参数 (p.global)'],
    ['issues', '仅异常与提示项'],
  ]
    .map(
      ([key, label]) =>
        `<button type="button" class="filter-pill" data-diag-filter="${key}" aria-pressed="${String(diagFilter === key)}">${label}</button>`,
    )
    .join('');

  const diagHtml = `<section class="panel result-card diagnostics-card">
    <div class="card-head">
      <h3>参数级收敛诊断</h3>
      <div class="filter-group" role="group" aria-label="筛选诊断参数">${filterButtons}</div>
    </div>
    <div id="diagnostics-table-wrap">${renderDiagnosticsTable(res.diagnostics, res.summary, diagFilter, escapeHtml)}</div>
  </section>`;

  const isotopes = res.parameters?.isotopes ?? [];
  const grouped = groupArtifacts(job.artifacts ?? [], isotopes);
  const renderGroup = (title, items, emptyText) => `<div class="artifact-group">
    <h4>${title}</h4>
    ${
      items.length
        ? `<ul class="artifact-list">${items
            .map(
              (item) =>
                `<li><a href="/api/jobs/${encodeURIComponent(job.id)}/files/${encodeURIComponent(item.file)}" download="${escapeHtml(item.file)}">${escapeHtml(item.label)} ↓</a></li>`,
            )
            .join('')}</ul>`
        : `<p class="artifact-empty">${emptyText}</p>`
    }
  </div>`;

  const artifactsHtml = `<section class="panel result-card artifacts-card">
    <div class="card-head">
      <h3>运行产物与复现档案</h3>
      <span class="subtle">仅列出本次任务实际生成的文件</span>
    </div>
    <div class="artifact-groups">
      ${renderGroup('图表与可视化', grouped.plots, '本次任务未生成 PDF 图表文件。')}
      ${renderGroup('结构化数据与映射', grouped.data, '暂无结构化数据文件。')}
      ${renderGroup('复现与排障档案', grouped.repro, '暂无复现档案文件。')}
    </div>
  </section>`;

  return `${bannerHtml}${kpiHtml}${forestHtml}${diagHtml}${artifactsHtml}`;
}

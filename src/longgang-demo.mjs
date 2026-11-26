import { nitrateDemo, nitrateFieldDraft, longgangEvidenceCsv } from '../shared/builtins.mjs';
import { parseCsv } from '../shared/data-files.mjs';

export { nitrateDemo, nitrateFieldDraft };

const assetBase = '/assets/longgang-nitrate-isotopes';
export const longgangAssets = {
  evidenceUrl: `${assetBase}/sources_A2_prd_southchina.csv`,
  a1SourceUrl: `${assetBase}/sources_A1_synthesized_longgang.csv`,
  syntheticSourceUrl: `${assetBase}/sources_A2_prd_southchina.csv`,
  syntheticMixtureUrl: `${assetBase}/mixture_nitrate_PRD_A2_demo.csv`,
  syntheticDiscriminationUrl: `${assetBase}/discrimination_baseline_zero.csv`,
  notesUrl: `${assetBase}/${encodeURIComponent('硝酸盐双同位素数据来源与说明.md')}`,
};

export function renderLonggangNitrateSection(escapeHtml) {
  return `<section class="nitrate-extras">
    <h3>硝酸盐教学示例参考文件（珠三角 A2）</h3>
    <div class="template-actions">
      <button id="open-nitrate-field" type="button" class="button primary">打开硝酸盐实测填写</button>
      <a class="button secondary" href="${escapeHtml(longgangAssets.syntheticSourceUrl)}" download="sources_A2_prd_southchina.csv">珠三角 A2 端元 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.syntheticMixtureUrl)}" download="mixture_nitrate_PRD_A2_demo.csv">演示混合样 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.syntheticDiscriminationUrl)}" download="discrimination_baseline_zero.csv">零分馏基线 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.notesUrl)}" download="硝酸盐双同位素数据来源与说明.md">下载来源表与适用说明</a>
    </div>
  </section>`;
}

export function renderLonggangFieldSection(escapeHtml) {
  const [head, ...rows] = parseCsv(longgangEvidenceCsv);
  const tableHtml = `<table aria-label="珠三角区域 A2 三端元基准表">
    <thead><tr>${head.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>`;

  return `<section class="nitrate-extras">
    <h3>珠三角 A2 三端元基准表与参考文件</h3>
    <p class="subtle">已预填珠三角 A2 三端元与零分馏基线。请先核对适用条件，并录入至少两条龙岗旱季独立配对混合样。</p>
    <div class="demo-table-scroll">${tableHtml}</div>
    <div class="template-actions">
      <a class="button secondary" href="${escapeHtml(longgangAssets.evidenceUrl)}" download="sources_A2_prd_southchina.csv">下载珠三角 A2 端元 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.a1SourceUrl)}" download="sources_A1_synthesized_longgang.csv">下载 A1 跨区对照 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.notesUrl)}" download="硝酸盐双同位素数据来源与说明.md">下载来源表与适用说明</a>
    </div>
  </section>`;
}

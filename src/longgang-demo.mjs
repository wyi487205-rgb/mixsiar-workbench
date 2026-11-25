import { nitrateDemo, nitrateFieldDraft, longgangEvidenceCsv } from '../shared/builtins.mjs';
import { parseCsv } from '../shared/data-files.mjs';

export { nitrateDemo, nitrateFieldDraft };

const assetBase = '/assets/longgang-nitrate-isotopes';
export const longgangAssets = {
  evidenceUrl: `${assetBase}/source_nitrate_evidence_INCOMPLETE.csv`,
  syntheticSourceUrl: `${assetBase}/source_nitrate_SYNTHETIC_means.csv`,
  syntheticMixtureUrl: `${assetBase}/mixture_nitrate_SYNTHETIC.csv`,
  syntheticDiscriminationUrl: `${assetBase}/discrimination_nitrate_SYNTHETIC.csv`,
  notesUrl: `${assetBase}/${encodeURIComponent('硝酸盐双同位素数据来源与说明.md')}`,
};

export function renderLonggangNitrateSection(escapeHtml) {
  return `<section class="nitrate-extras">
    <h3>硝酸盐教学示例参考文件</h3>
    <div class="template-actions">
      <button id="open-nitrate-field" type="button" class="button primary">打开硝酸盐实测填写</button>
      <a class="button secondary" href="${escapeHtml(longgangAssets.syntheticSourceUrl)}" download="source_nitrate_SYNTHETIC_means.csv">人工来源 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.syntheticMixtureUrl)}" download="mixture_nitrate_SYNTHETIC.csv">人工混合样 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.syntheticDiscriminationUrl)}" download="discrimination_nitrate_SYNTHETIC.csv">人工分馏 CSV</a>
    </div>
  </section>`;
}

export function renderLonggangFieldSection(escapeHtml) {
  const [head, ...rows] = parseCsv(longgangEvidenceCsv);
  const tableHtml = `<table aria-label="实测双同位素来源草稿，含缺失值">
    <thead><tr>${head.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>`;

  return `<section class="nitrate-extras">
    <h3>硝酸盐实测端元对照与参考文件</h3>
    <p class="subtle">NA 表示缺失值，对应实测草稿中的空白单元格。</p>
    <div class="demo-table-scroll">${tableHtml}</div>
    <div class="template-actions">
      <a class="button secondary" href="${escapeHtml(longgangAssets.evidenceUrl)}" download="source_nitrate_evidence_INCOMPLETE.csv">下载待补齐来源 CSV</a>
      <a class="button secondary" href="${escapeHtml(longgangAssets.notesUrl)}" download="硝酸盐双同位素数据来源与说明.md">下载来源表与适用说明</a>
    </div>
  </section>`;
}

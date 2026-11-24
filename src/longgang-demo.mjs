import { defaultConfig, headers } from '../shared/model.mjs';
import { importTables, parseCsv } from '../shared/data-files.mjs';

const evidenceCsv = `Source,Meand15N,SDd15N,Meand18O,SDd18O,n
Domestic_Septic_Shenzhen_Candidate,7.072,NA,29.642,NA,NA
Industrial_Longgang_Pending,NA,NA,NA,NA,NA
Groundwater_Pingshan_Candidate,NA,NA,NA,NA,NA
`;

const syntheticSourceCsv = `Source,Meand15N,SDd15N,Meand18O,SDd18O,n
SYNTHETIC_Domestic,12,0.816496580928,4,0.816496580928,4
SYNTHETIC_Industrial,0,0.816496580928,19,0.816496580928,4
SYNTHETIC_Groundwater,7,0.816496580928,9,0.816496580928,4
`;

const syntheticMixtureCsv = `Sample,d15N,d18O
SYNTHETIC_M01,8.0,8.4
SYNTHETIC_M02,8.2,8.6
SYNTHETIC_M03,8.1,8.7
SYNTHETIC_M04,8.3,8.5
SYNTHETIC_M05,7.9,8.5
SYNTHETIC_M06,8.1,8.3
`;

const syntheticDiscriminationCsv = `Source,Meand15N,SDd15N,Meand18O,SDd18O
SYNTHETIC_Domestic,0,0,0,0
SYNTHETIC_Industrial,0,0,0,0
SYNTHETIC_Groundwater,0,0,0,0
`;

const assetBase = '/assets/longgang-nitrate-isotopes';
const evidenceUrl = `${assetBase}/source_nitrate_evidence_INCOMPLETE.csv`;
const syntheticSourceUrl = `${assetBase}/source_nitrate_SYNTHETIC_means.csv`;
const syntheticMixtureUrl = `${assetBase}/mixture_nitrate_SYNTHETIC.csv`;
const syntheticDiscriminationUrl = `${assetBase}/discrimination_nitrate_SYNTHETIC.csv`;
const notesUrl = `${assetBase}/${encodeURIComponent('硝酸盐双同位素数据来源与说明.md')}`;

export const nitrateDemo = importTables(
  { mixture: syntheticMixtureCsv, sources: syntheticSourceCsv, discrimination: syntheticDiscriminationCsv },
  defaultConfig,
);

const nitrateHeaders = headers(nitrateDemo.isotopes);
const evidenceRows = parseCsv(evidenceCsv).map((row) => row.map((cell) => (cell === 'NA' ? '' : cell)));

export const nitrateFieldDraft = {
  isotopes: nitrateDemo.isotopes,
  tables: {
    mixture: [nitrateHeaders.mixture],
    sources: evidenceRows,
    discrimination: [nitrateHeaders.discrimination, ...evidenceRows.slice(1).map((row) => [row[0]])],
  },
  config: { ...defaultConfig, iterations: 100000, burn: 50000, thin: 50 },
};

export function renderLonggangDialog(escapeHtml) {
  function renderCsvTable(csvText, label) {
    const [head, ...rows] = parseCsv(csvText);
    return `<table aria-label="${label}">
      <thead><tr>${head.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;
  }

  return `<dialog id="longgang-demo" class="panel demo-dialog" aria-labelledby="longgang-demo-title">
    <div class="demo-heading">
      <h2 id="longgang-demo-title">龙岗旱季 · 硝酸盐双同位素</h2>
      <form method="dialog"><button class="button secondary" autofocus>关闭</button></form>
    </div>
    <p><code>d15N</code> = δ¹⁵N–NO₃⁻（AIR），<code>d18O</code> = δ¹⁸O–NO₃⁻（VSMOW），单位均为 ‰。实际样品须核对这两个参考标度。</p>
    <p><strong>实测端元尚不完整，暂不能计算龙岗贡献率。</strong> 未收到目标管段混合样；旱季候选入管来源暂设为生活污水、工业排水和地下水入渗，需由现场调查确认。</p>
    <h3>已核验文献值与缺口</h3>
    <ul class="demo-sources">
      <li><strong>生活污水候选</strong> · 深圳某社区化粪池，δ¹⁵N 组均值 7.072‰，δ¹⁸O 组均值 29.642‰。SD、ST 样本量、行政区、季节及标度未核实，实际纳管出口代表性待确认。<a href="https://doi.org/10.1016/j.wroa.2026.100583" target="_blank" rel="noreferrer">Zou 等，补充表 S1</a></li>
      <li><strong>地下水区域参照</strong> · 相邻坪山区麻雀坑水流域，2020 年 12 月枯水期。δ¹⁵N 范围 7.60–20.16‰，δ¹⁸O 范围 2.25–25.39‰；配对原始值、SD 和有效 n 待取得。含水层、用地和入渗联系可能不同，不将范围转成均值和 SD。<a href="https://doi.org/10.13284/j.cnki.rddl.003678" target="_blank" rel="noreferrer">黄颖等，表 1、图 5–6，第 1402、1404–1405 页</a></li>
      <li><strong>龙岗工业排水与本地入渗水</strong> · 既有和美排口、东江监测井资料只有氮浓度，硝酸盐双同位素缺失。氨氮、水中氧同位素及管内混合水均不能代填本次端元。</li>
    </ul>
    <h3>实测来源草稿 · NA 为缺失，补齐前不可运行</h3>
    <div class="demo-table-scroll">${renderCsvTable(evidenceCsv, '实测双同位素来源草稿，含缺失值')}</div>
    <div class="template-actions">
      <button id="open-nitrate-field" class="button secondary">打开硝酸盐实测填写</button>
      <a class="button secondary" href="${escapeHtml(evidenceUrl)}" download="source_nitrate_evidence_INCOMPLETE.csv">下载待补齐来源 CSV</a>
      <a class="button secondary" href="${escapeHtml(notesUrl)}" download="硝酸盐双同位素数据来源与说明.md">下载来源表与适用说明</a>
    </div>
    <h3>人工双同位素示例 · 仅验证软件流程</h3>
    <p>下列全部数值均为人工设计，与上述文献实测值分开。来源 SD 和 n 来自各 4 条人工重复，混合样共 6 条。零分馏仅为人工场景假设。不能据此解释龙岗污染来源。</p>
    <div class="template-actions">
      <button id="load-nitrate-demo" class="button secondary">载入人工双同位素示例</button>
      <a class="button secondary" href="${escapeHtml(syntheticSourceUrl)}" download="source_nitrate_SYNTHETIC_means.csv">人工来源 CSV</a>
      <a class="button secondary" href="${escapeHtml(syntheticMixtureUrl)}" download="mixture_nitrate_SYNTHETIC.csv">人工混合样 CSV</a>
      <a class="button secondary" href="${escapeHtml(syntheticDiscriminationUrl)}" download="discrimination_nitrate_SYNTHETIC.csv">人工分馏 CSV</a>
    </div>
    <div class="demo-table-scroll">${renderCsvTable(syntheticSourceCsv, '人工硝酸盐双同位素来源')}</div>
    <p>载入会同步三张输入表及示踪字段为 <code>d15N, d18O</code>。来源格式为 means，无分组，关闭浓度依赖。真实管网须评估硝化、反硝化及分馏后再拟合。</p>
  </dialog>`;
}

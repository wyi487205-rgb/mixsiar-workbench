import { defaultConfig, headers } from './model.mjs';
import { importTables, parseCsv } from './data-files.mjs';

export const longgangEvidenceCsv = `Source,Meand15N,SDd15N,Meand18O,SDd18O,n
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

export const nitrateDemo = importTables(
  { mixture: syntheticMixtureCsv, sources: syntheticSourceCsv, discrimination: syntheticDiscriminationCsv },
  defaultConfig,
);

const nitrateHeaders = headers(nitrateDemo.isotopes);
const evidenceRows = parseCsv(longgangEvidenceCsv).map((row) => row.map((cell) => (cell === 'NA' ? '' : cell)));

export const nitrateFieldDraft = {
  isotopes: nitrateDemo.isotopes,
  tables: {
    mixture: [nitrateHeaders.mixture],
    sources: evidenceRows,
    discrimination: [nitrateHeaders.discrimination, ...evidenceRows.slice(1).map((row) => [row[0]])],
  },
  config: { ...defaultConfig, iterations: 100000, burn: 50000, thin: 50 },
};

export const longgangNitrateNotes = `# 硝酸盐双同位素 · 教学示例

\`d15N\` = δ¹⁵N–NO₃⁻（AIR），\`d18O\` = δ¹⁸O–NO₃⁻（VSMOW），单位均为 ‰。

当前预填数值为人工设计。3 个来源端元（\`SYNTHETIC_Domestic\`、\`SYNTHETIC_Industrial\`、\`SYNTHETIC_Groundwater\`）的均值、SD 和 \`n = 4\` 来自各 4 条人工重复。混合样共 6 条，零分馏仅为人工场景假设。

本示例仅用于验证 MixSIAR 软件流程，不能据此解释龙岗实测污染来源。如需查看龙岗旱季文献端元缺口或录入实测数据，请切换至「硝酸盐双同位素 · 实测填写」。
`;

export const longgangFieldNotes = `# 龙岗旱季 · 硝酸盐双同位素实测填写草稿

\`d15N\` = δ¹⁵N–NO₃⁻（AIR），\`d18O\` = δ¹⁸O–NO₃⁻（VSMOW），单位均为 ‰。实际样品须核对这两个参考标度。

**实测端元尚不完整，暂不能计算龙岗贡献率。** 未收到目标管段混合样；旱季候选入管来源暂设为生活污水、工业排水和地下水入渗，需由现场调查确认。

## 已核验文献值与缺口

- **生活污水候选**：深圳某社区化粪池，δ¹⁵N 组均值 7.072‰，δ¹⁸O 组均值 29.642‰。SD、ST 样本量、行政区、季节及标度未核实，实际纳管出口代表性待确认（Zou 等，2026，补充表 S1）。
- **地下水区域参照**：相邻坪山区麻雀坑水流域，2020 年 12 月枯水期。δ¹⁵N 范围 7.60–20.16‰，δ¹⁸O 范围 2.25–25.39‰；配对原始值、SD 和有效 n 待取得。不将范围转成均值和 SD（黄颖等，2023，表 1）。
- **龙岗工业排水与本地入渗水**：既有和美排口、东江监测井资料只有氮浓度，硝酸盐双同位素缺失。氨氮、水中氧同位素及管内混合水均不能代填本次端元。

## 草稿预填与补齐

仅生活污水候选填入已核验均值（7.072 / 29.642），其余缺失 SD、n 与工业/地下水端元保留空值。补全混合样、端元统计值与分馏校正后方可运行。
`;

export const builtinDatasets = [
  {
    sourceType: 'builtin-carbon',
    name: '碳氮双同位素 · 教学示例',
    notes: '',
    data: null, // Uses example from model.mjs in server/datasets.mjs
  },
  {
    sourceType: 'builtin-nitrate',
    name: '硝酸盐双同位素 · 教学示例',
    notes: longgangNitrateNotes,
    data: nitrateDemo,
  },
];

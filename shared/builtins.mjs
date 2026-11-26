import { defaultConfig, headers } from './model.mjs';
import { importTables, parseCsv } from './data-files.mjs';

export const longgangEvidenceCsv = `Source,Meand15N,SDd15N,Meand18O,SDd18O,n
Soil_Nitrogen,0.440000,1.300000,4.000000,2.193171,10
Manure_Sewage,10.100000,6.800000,10.100000,3.400000,6
Chemical_Fertilizer,-1.300000,1.500000,4.000000,2.193171,4
`;

const prdA2MixtureDemoCsv = `Sample,d15N,d18O
DEMO_LG01,6.1,7.7
DEMO_LG02,6.6,8.0
DEMO_LG03,5.6,7.4
DEMO_LG04,7.1,8.3
DEMO_LG05,6.3,7.9
DEMO_LG06,6.8,8.1
`;

const prdA2DiscriminationCsv = `Source,Meand15N,SDd15N,Meand18O,SDd18O
Soil_Nitrogen,0,0,0,0
Manure_Sewage,0,0,0,0
Chemical_Fertilizer,0,0,0,0
`;

export const nitrateDemo = importTables(
  { mixture: prdA2MixtureDemoCsv, sources: longgangEvidenceCsv, discrimination: prdA2DiscriminationCsv },
  defaultConfig,
);

const nitrateHeaders = headers(nitrateDemo.isotopes);
const evidenceRows = parseCsv(longgangEvidenceCsv);
const zeroDiscrRows = parseCsv(prdA2DiscriminationCsv);

export const nitrateFieldDraft = {
  isotopes: nitrateDemo.isotopes,
  tables: {
    mixture: [nitrateHeaders.mixture],
    sources: evidenceRows,
    discrimination: zeroDiscrRows,
  },
  config: { ...defaultConfig, iterations: 100000, burn: 50000, thin: 50 },
};

const a2SourceNotes = `## 珠三角 A2 三端元（均值 ± SD，依次为氮和氧）

- **Soil_Nitrogen（土壤氮，SN）**（\`+0.44 ± 1.30‰\` / \`+4.00 ± 2.193171‰\`，\`n = 10\`）。惠州木沥河土壤 KCl 提取液实测氮，氧用区域硝化理论窗。
- **Manure_Sewage（粪便与污水，M&S）**（\`+10.10 ± 6.80‰\` / \`+10.10 ± 3.40‰\`，\`n = 6\`）。惠州木沥河菜地化粪池与小型污水厂进水双同位素实测。
- **Chemical_Fertilizer（化肥氮，CF，铵态肥 AF 情景）**（\`-1.30 ± 1.50‰\` / \`+4.00 ± 2.193171‰\`，\`n = 4\`）。惠州木沥河一份尿素和两份复合肥提供实测氮，氧用同一理论窗。原实测 \`n = 3\`，按本方案有效样本量下限设 \`4\`，实际观测仍为三份。

氮数据及 M&S 的氧数据来自 Yang et al. (2023，表 1)。Zhao et al. (2017，表 2–3) 的深圳自来水支持 \`+4.04‰\` 的硝化氧年中心。A2 沿用惠州理论值 \`+4.00 ± 0.90‰\`，叠加过程变异 \`σ_proc = 2.0‰\` 后合成 \`SD = 2.193‰\`。

SN 与 CF 共用氧窗，二维重叠 **53.17%**，两源后验容易负相关。汇报 \`SN + CF\` 时，对同一链、同一迭代的 MCMC 抽样逐项求和，再用合并抽样计算中位数和 95% CrI。直接相加两个单源区间的端点会丢失后验相关性。
`;

const a2ScopeNotes = `## 适用管段与工业园区情景

三端元适用于无显著涉氮工业点源的龙岗旱季居住或商业管段。用逐时雨量、管流与雨污分流资料核实无直接降雨入流，再做四源大气输入（AP）敏感性检验。确认 AP 后验 95% CrI 上限可忽略后，方可采用三端元主结果。零分馏为基准假设。估计量是取样时溶解态 NO₃⁻ 的表观贡献比例，换算水量或总氮占比及污染负荷须另有转化、浓度和流量依据。

若电子/PCB、电镀、表面处理或化工等涉氮生产废水接入目标管段，须在入管前独立配对补采工业排水端元，或按工程目的改组为「生活污水 + 工业排水 + 地下水入渗/背景源」。坪地和美科技 8 条排口验收记录及东江公司 6 口监测井的硝酸盐双同位素均为 \`NA\`。
`;

export const longgangNitrateNotes = `# 硝酸盐双同位素 · 教学示例（珠三角区域端元 A2）

\`d15N\` = δ¹⁵N–NO₃⁻（AIR），\`d18O\` = δ¹⁸O–NO₃⁻（VSMOW），单位均为 ‰。

6 条混合样（\`DEMO_LG01\`–\`DEMO_LG06\`）为落在 A2 混合空间内的**流程演示用模拟值，非龙岗管网实测**。录入实测混合样请打开「硝酸盐双同位素 · 实测填写」。

${a2SourceNotes}
${a2ScopeNotes}
龙岗本地待补五项数据包括目标管段旱季混合样、原生活污水端元、工业排口端元、实际入渗地下水端元，以及同步管内过程与水化学指标。
`;

export const longgangFieldNotes = `# 龙岗旱季 · 硝酸盐双同位素实测填写（珠三角 A2 基准模板）

\`d15N\` = δ¹⁵N–NO₃⁻（AIR），\`d18O\` = δ¹⁸O–NO₃⁻（VSMOW），单位均为 ‰。实测样品须核对实验室标度与校准标准。

模板预填 A2 区域代理端元与零分馏基线。工作台最少需要 2 条龙岗旱季独立配对水样，当前混合样本表仅有表头。

${a2SourceNotes}
${a2ScopeNotes}
同目录提供跨区综合 A1、含硝态肥 A1b、全球基准 A3 及反硝化分馏敏感性情景（Xia et al., 2017，\`f = 0.80\`）。大亚湾直接降雨 δ¹⁸O 为 +50.6 至 +81.1‰，可用于 AP 上限敏感性检验（Wu et al., 2018）。

## 龙岗五项本地实测缺口

- **目标管段混合样**。连续无雨基流期按支管或汇水节点采集配对样。
- **本地原生活污水**。采集入管前未经显著转化的原污水。深圳社区化粪池（Zou et al., 2026，均值 +7.072 / +29.642‰）受强还原反硝化改造，资料缺配对 SD 和有效 n，仅用于理解管内过程。
- **工业排口**。涉氮工业点源接入时，采集独立的入管前排水端元。
- **实际入渗地下水**。核实与管段水力连通后配对采样。坪山枯水期地下水（黄颖等，2023，范围 +7.60–20.16 / +2.25–25.39‰）仅作区域参照。
- **同步过程与水化学**。同步测定 NO₃⁻、NH₄⁺、NO₂⁻、Cl⁻、DO、ORP 及现场 δ¹⁸O–H₂O，判断混合与反硝化条件。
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

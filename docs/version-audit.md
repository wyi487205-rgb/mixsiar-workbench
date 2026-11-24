# Univer 1.5.0 版本、API 与许可核查

核查日期：2026-11-16。本项目依据固定的 `v1.5.0` 官方源码及实际安装的 npm `1.5.0` 包核查；滚动更新的在线 API 文档不作为该版本可用性的依据。运行验证另见项目验证记录，类型声明存在本身不等于浏览器测试通过。

## 采用的包及开源范围

| 项目 | 核查结果 | 官方版本证据 |
| --- | --- | --- |
| `@univerjs/presets` | npm 已实际安装 `1.5.0`；声明 Apache-2.0；提供 `createUniver` | [v1.5.0 包声明](https://github.com/dream-num/univer/blob/v1.5.0/presets/package.json) |
| `@univerjs/preset-sheets-core` | npm 已实际安装 `1.5.0`；声明 Apache-2.0；提供基础表格预设 | [v1.5.0 包声明](https://github.com/dream-num/univer/blob/v1.5.0/presets/packages/preset-sheets-core/package.json) |
| 基础表格、公式栏、单元格编辑及格式 | 预设组合开源 `@univerjs/sheets`、`sheets-ui`、`sheets-formula`、`sheets-numfmt` 等插件；该预设不含 Exchange 文件转换插件 | [v1.5.0 预设源码](https://github.com/dream-num/univer/blob/v1.5.0/presets/packages/preset-sheets-core/src/preset.ts) |
| React / RxJS | 此版预设 peerDependencies 允许 React 19；RxJS 要求 ≥7 | [v1.5.0 peerDependencies](https://github.com/dream-num/univer/blob/v1.5.0/presets/packages/preset-sheets-core/package.json#L73) |

根项目将两个直接 Univer 依赖精确指定为 `1.5.0`，不使用 `^`、`~` 或 `latest`；发布包中的内部 Univer 依赖也均为 `1.5.0`。安装结果由 [pnpm-lock.yaml](../pnpm-lock.yaml) 固定。本项目不安装 `@univerjs-pro/*`，不配置商业许可密钥，也不依赖商业服务器。

## 实际可用的 API

下表同时核对了 npm 包的 `lib/types` 声明和官方 `v1.5.0` 源码。数值行列索引为 **0-based**；界面校验错误统一显示为 **1-based** Excel 单元格坐标。

| 用途 | 1.5.0 API | 版本源码 |
| --- | --- | --- |
| 创建实例 | `createUniver({ locale, locales, presets })` 返回 `univer`、`univerAPI` | [preset.ts](https://github.com/dream-num/univer/blob/v1.5.0/presets/src/preset.ts) |
| 装载中文表格 | `UniverSheetsCorePreset({ container })`，`@univerjs/preset-sheets-core/locales/zh-CN`，预设 CSS `lib/index.css` | [预设](https://github.com/dream-num/univer/blob/v1.5.0/presets/packages/preset-sheets-core/src/preset.ts)、[包 exports](https://github.com/dream-num/univer/blob/v1.5.0/presets/packages/preset-sheets-core/package.json) |
| 创建表格数据 | `univerAPI.createWorkbook(...)` 接受部分 `IWorkbookData`，`sheets` 中使用 `cellData` | [FUniver Sheets 扩展](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/f-univer.ts) |
| 读取工作簿快照 | `fWorkbook.save(): IWorkbookData`，返回 Univer JSON 快照 | [FWorkbook](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/f-workbook.ts) |
| 定位表格和单元格 | `getSheetBySheetId`、`setActiveSheet`、`getRange(row, column, numRows, numColumns)` / `getRange('B2')`、`setActiveRange` | [FWorkbook](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/f-workbook.ts)、[FWorksheet](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/f-worksheet.ts) |
| 读取与写入矩阵 | `fRange.getValues()` 返回二维值矩阵；`fRange.setValues(...)` 写入范围 | [FRange](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/f-range.ts) |
| 结果禁止编辑 | `fWorkbook.setEditable(false)`，设置开源 `WorkbookEditablePermission` 权限点 | [FWorkbook.setEditable](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/f-workbook.ts#L541) |
| 更完整的只读权限模式 | `await fWorkbook.getWorkbookPermission().setReadOnly()` 在该版本也存在，等价于 viewer 模式；本项目无需协作/分享权限系统 | [FWorkbookPermission](https://github.com/dream-num/univer/blob/v1.5.0/packages/sheets/src/facade/permission/f-workbook-permission.ts) |

只读是默认交互约束；模型结果以服务端任务文件为准。浏览器端修改权限或本地快照不会改写已保存的模型结果。

## 网页表格与 Excel 文件的明确区别

本项目完成的是：浏览器中的 Excel 风格表格 → JSON 值矩阵 → 后端 MixSIAR CSV → 真实 R/JAGS 运行 → JSON 统计结果 → Univer 结果工作簿。**浏览器有表格，不意味着已经能读取或生成 `.xlsx`。** `save()` 保存的是 Univer `IWorkbookData`，不能将其改名为 `.xlsx`。

`v1.5.0` 官方说明将基础 Web SDK 与单独发行、单独许可的 Server SDK/Office 文件转换分开；Exchange 才负责 OOXML 文件与快照的转换。开源 core preset 没有自动赋予这些能力。[该版本范围与许可说明](https://github.com/dream-num/univer/blob/v1.5.0/README.md#scope-and-licensing)。

本最小版本**不提供 `.xlsx` 导入/导出**，不调用商业 Exchange API，不声称保留 Excel 宏、公式、图表或完整格式。后续若增加文件支持，应独立核实所选开源转换库的固定版本及许可，将指定工作表的单元格值映射为本项目三张输入表，复用同一校验器；导出则把统计值、参数和诊断映射为单元格。应另做数值精度、空值、Unicode 来源名和往返转换测试，不能宣称与 Excel 完全兼容。

## 许可及分发边界

Univer 本次使用的包按 Apache-2.0 使用，可用于商业应用；分发时须随附许可、保留相关版权及归属通知，修改上游文件时须标注修改；如上游附带 NOTICE，须按许可保留适用内容。许可不授予任意使用商标的权利。这里不将商业扩展纳入 Apache 许可。[v1.5.0 LICENSE](https://github.com/dream-num/univer/blob/v1.5.0/LICENSE)。

R 模型端另行采用 MixSIAR **3.1.12 / GPL-3**，该软件声明要求 R ≥3.6.0、JAGS ≥4.3。已安装包的 `DESCRIPTION` 与当前官方仓库声明一致。部署或再分发 R、JAGS、MixSIAR 及其依赖时分别遵循相应许可；不能把整个模型运行环境标成 Apache-2.0。[MixSIAR 官方 DESCRIPTION](https://github.com/brianstock/MixSIAR/blob/master/DESCRIPTION)。

## 核查限制

官方文档站和部分 GitHub 文本经本机 `agent-browser read` 返回解码错误，已改用网络读取工具访问上述官方固定 tag 源码，并对照本地实际发布包。没有将文档站当前版本的商业 API 当作 1.5.0 开源功能。文件转换、协作及复杂模型设计不在本次实现与验证范围内。

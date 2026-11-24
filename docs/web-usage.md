# MixSIAR 在线表格工作台

在本机浏览器编辑 Univer 1.5.0 工作表，由 Node.js 启动独立 R/MixSIAR/JAGS 进程，最后将真实后验统计、诊断和参数写回只读 Univer 工作表。人工教学输入用于软件验证；应用不生成模拟模型结果。

## 架构、目录和接口

```text
浏览器 / Univer 1.5.0
    │ 三张表 + MCMC配置，JSON
    ▼
Node.js HTTP 服务 ── 共用校验 ── 独立任务目录 / 单任务FIFO队列
    │ spawn Rscript（异步，页面轮询）
    ▼
R → MixSIAR 3.1.12 → rjags / JAGS
    │ 后验抽样、诊断、原始拟合、版本参数
    ▼
JSON API → Univer 只读结果工作簿
```

```text
src/                   中文前端、Univer输入/只读结果工作簿
shared/model.mjs       表头、人工示例、前后端共用校验
server/index.mjs       HTTP接口、静态文件/Vite开发中间件
server/jobs.mjs        幂等提交、FIFO、任务持久化与R进程
server/runtime.mjs     查找R与项目R库、运行环境检测
r/worker.R             校验CSV、生成模型、真实采样、统计与诊断
r/doctor.R             检查R依赖及真实JAGS微采样
r/install.R            向项目专用r/library安装R依赖
tests/                 Node原生测试（无需额外测试框架）
scripts/verify-model.mjs 经过HTTP启动真实模型的闭环验证
docs/version-audit.md   Univer指定版本的API与许可核查
docs/verification.md    本机实测记录及验证边界
data/jobs/<UUID>/      各任务的独立输入、日志、模型、结果（忽略Git）
```

不引入前端框架或后端Web框架：TypeScript + Vite负责前端构建，Univer自身的React依赖由包管理器安装；Node原生HTTP和文件系统足够支撑本地单机队列。R/JAGS运行在本机，不适用于纯静态托管或Cloudflare Worker。

| 接口 | 行为 |
| --- | --- |
| `GET /api/health` | Node状态、Univer版本、R依赖与JAGS采样检查 |
| `GET /api/draft`、`PUT /api/draft` | 读取、保存当前数据集及各数据集的编辑草稿 |
| `POST /api/jobs` | 校验→持久化→202返回任务；相同幂等键返回同一任务 |
| `GET /api/jobs` | 任务列表，包含持久化状态、数据集名称和时间 |
| `GET /api/jobs/:id` | 状态、错误；成功时含result |
| `GET /api/jobs/:id/input` | 本次原始规范化输入与请求MCMC配置 |
| `GET /api/jobs/:id/result` | 仅成功后提供真实后验结果 |
| `GET /api/jobs/:id/files/:name` | 白名单内输入、配置、日志及模型产物下载 |

POST需 `Content-Type: application/json` 和 `Idempotency-Key: <crypto.randomUUID()>`。请求示例（真实完整样例见 `shared/model.mjs`）：

```json
{
  "isotopes": ["d13C", "d15N"],
  "tables": {
    "mixture": [["Sample", "d13C", "d15N"], ["M01", -22.1, 7.2], ["M02", -21.5, 7.8]],
    "sources": [["Source", "Meand13C", "SDd13C", "Meand15N", "SDd15N", "n"], ["A", -28, 1, 3, 0.6, 20], ["B", -16, 1, 12, 0.8, 20]],
    "discrimination": [["Source", "Meand13C", "SDd13C", "Meand15N", "SDd15N"], ["A", 0, 0, 0, 0], ["B", 0, 0, 0, 0]]
  },
  "config": {"iterations": 6000, "burn": 3000, "thin": 3, "chains": 3, "seed": 20261116}
}
```

状态为 `queued / running / succeeded / failed`。422错误含 `errors: [{sheet:"sources",row:2,column:3,message:"来源标准差必须 > 0。"}]`，行列均从1开始且包含表头。相同幂等键不同输入为409；键保存在磁盘并跨重启保留。模型进程异常/缺包/JAGS失败/超时均记录为failed并可查看日志。成功意味着完成计算和导出，诊断是否合格由result.convergence单独说明。

每次运行保存自己的CSV、配置、日志、模型和拟合文件，不共享工作目录。重启将未完成任务标记失败，避免把中断当作成功；重新运行使用新任务。默认每次只运行一个模型，最多30个待运行任务，每任务最长1小时。服务器应仅运行一个实例；本实现面向可信本地单用户，绑定127.0.0.1，不包含远程部署、身份认证或自动清理研究数据。

## 环境与启动

需要 Node.js ≥22（本机验证24.22.1）、pnpm 11、R、JAGS 4.x，以及R包 MixSIAR **3.1.12**、rjags、R2jags、coda、jsonlite。MixSIAR及其依赖可能需要R编译工具/系统开发库。先安装系统R和[JAGS官方发行版](https://mcmc-jags.sourceforge.io/)；Linux可使用发行版的 `r-base r-base-dev jags r-cran-rjags` 包。Windows需与64位R匹配的JAGS；若需源码编译则安装匹配的Rtools。

```powershell
pnpm install

# 新机器：先安装R/JAGS，再把包安装到项目专用r/library
Rscript --vanilla r/install.R

# 注意run不能省略：pnpm doctor是pnpm自己的命令
pnpm run doctor
pnpm dev
```

打开 **http://127.0.0.1:3000**。使用“载入示例”→“检查数据”→“运行模型”→等待完成→切换结果工作簿。示例的零分馏是教学假设，应用于真实数据前需提供有科学依据的分馏值。

已有本机 IsotopePractice R 安装会自动发现，并组合其R库与项目R库。也可在启动服务的同一终端显式指定路径（只影响该进程）：

```powershell
$env:RSCRIPT = 'C:\path\to\R\bin\Rscript.exe'
$env:R_LIBS_USER = 'C:\path\to\R-library'
pnpm run doctor
pnpm dev
```

Linux/macOS可用 `RSCRIPT=/path/to/Rscript R_LIBS_USER=/path/to/library pnpm dev`。已在PATH的Rscript无需配置。更改R路径或包后重启服务以刷新环境检查。

生产构建依然是本地服务：

```powershell
pnpm build
pnpm start
```

端口可通过环境变量 `PORT` 修改。无需数据库、API密钥或商业Univer服务。

## 数据填写规则

页面默认使用 `d13C`、`d15N`（δ值，‰）；三个工作表的同位素名称、顺序、参考标准和单位必须一致。API支持1–4个同位素；网页可修改同位素配置，必须同步修改三张表的所有对应字段与数据。同位素重命名或增加不能只改一张表。第1行是严格匹配的字段标题，数据从第2行开始。

| 表 | 必填字段 | 规则 |
| --- | --- | --- |
| 混合样本 | `Sample,d13C,d15N` | Sample唯一文本；每行独立混合样本，至少2行 |
| 来源端元 | `Source,Meand13C,SDd13C,Meand15N,SDd15N,n` | 每来源1行；Mean为均值，SD为样本标准差且>0；n为实测样本量整数≥2；至少2来源 |
| 分馏校正 | `Source,Meand13C,SDd13C,Meand15N,SDd15N` | 来源名称与来源端元完全匹配，每来源1行；SD≥0；Mean可为0或负数 |

所有数值必须有限，允许负数和科学计数法，不接受公式、单位字符串、NaN/Infinity。名称大小写敏感，无首尾空格，最多80字符。中文、空格及数字形文本可作来源名称，R端通过稳定内部ID映射并保留 `source_mapping.csv`。最多2000混合样本、20来源；中间空行会定位为缺失，尾部空白网格不作为数据。

分馏按MixSIAR约定加到来源签名上。来源SD不能把标准误直接当作SD；只有已知有效n且科学上合理时才转换。表格校验不能识别错误的参考尺度、遗漏来源、样本不独立或零分馏假设不成立。

## 基础模型与解释边界

- 所有混合样本共用一个全局来源比例，不含协变量、分组/随机效应或浓度依赖；输入来源为 `data_type="means"`。
- `resid_err=TRUE, process_err=TRUE`；至少两个独立混合样本。若采样设计要求单样本、不同组别或其他误差结构，应另行建模。
- 先验为各来源 `alpha=1` 的Dirichlet，代码显式传入，不从示例“已知比例”推导先验。
- 默认每链6000迭代、预热3000、间隔3、3链、seed=20261116；即每链保留1000次。用于软件流程检查，不保证收敛。可增加迭代及预热，例如100000/50000/10/3。
- R2jags实际预热至少为迭代数一半，前后端校验要求burn≥iterations/2，并记录 `effectiveBurn`。R端记录实际版本、RNG、参数、输入以及拟合对象；相同R/JAGS/包版本及输入和seed可重现本次流程，跨版本不承诺逐位相等。

结果为全局来源比例，单位 **0–1**；百分比需乘100。工作表包含后验均值、中位数、SD及2.5%–97.5%分位数（边际95%贝叶斯可信区间）。各来源均值合计约1；中位数不必恰好合计1。比例的物理意义依赖研究设计，不能自动当作质量负荷比例。

诊断从真实后验链通过coda计算，覆盖全部监测参数（含贡献比例及其他参数），展示经典Gelman–Rubin PSRF点估计及上限、coda ESS、逐链Geweke z。使用PSRF≤1.05、ESS≥400作筛查阈值；诊断非有限值也需复核；Geweke |z|>1.96给出警告，需考虑多参数比较的偶然超限。每链保留少于1000次也明确提示采样不足。这不是现代rank-normalized R-hat，阈值通过也不能证明科学模型正确；应检查轨迹、同位素空间、来源可辨识性以及对先验/分馏的敏感性。

## 在线表格和Excel文件的区别

Univer开源Sheet是浏览器内的编辑/渲染引擎，应用通过1.5.0 Facade API读取网格与创建只读结果。**当前版本未实现 `.xlsx` 导入、导出**，不调用商业Office转换服务，也未引入其他版本API。JSON/CSV任务存档用于复现，不是Excel文件转换。之后若需要Excel文件，可另评估开源ExcelJS等转换库，把单元格值映射到同一三表schema并复用校验；公式、格式、合并单元格等兼容性需另外测试。详见[版本与许可核查](./version-audit.md)。

## 验证

```powershell
pnpm test                  # 非法输入、单元格坐标、重复提交/409、进程失败、任务恢复
pnpm run doctor            # 实际R包加载+JAGS微采样
pnpm run verify:model      # 启动临时HTTP服务并调用实际MixSIAR/JAGS；请先停止主服务
node r/smoke.mjs           # 真实R采样、同seed复现、Unicode来源/乱序校正、非法SD
pnpm build                 # TypeScript与生产打包
```

真实验证任务保留在 `data/jobs`，不提交Git。浏览器和实测细节、未验证内容见[验证记录](./verification.md)。

第三方许可：Univer开源包Apache-2.0；MixSIAR为GPL-3。该应用分别调用这些依赖，不包含商业Univer模块。对外分发R环境、Univer构建或修改后的包时，需保留其许可证/NOTICE并履行相应源码提供义务。审计文档给出官方依据；本项目未完成所有传递依赖的独立许可审计。

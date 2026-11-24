# MixSIAR Workbench 项目交接

更新日期：2026-11-24。下文路径以项目根目录为起点，带 `%` 的路径是 Windows 用户目录。

## 随附文件

- [Windows x64 安装包（v0.2.1）](release/MixSIAR-Workbench-Setup-0.2.1-x64.exe)。这是现有 NSIS 安装器。首次启动时可用应用内向导检查和准备 R/JAGS。
- [README.md](README.md)。包含安装步骤、首次启动、配置、三表导入和运行说明。

一并移交时可使用项目 `release/` 下的 `MixSIAR-Workbench-0.2.1-handoff.zip`。解压后保留原有目录结构，以上链接即可打开归档里的对应文件。

安装包 SHA256 为 `6d609547a5f6250215e1cf604175f12c0f3400fda9a89e9b95a7b0c901d7cabc`。

## 项目概况

MixSIAR Workbench v0.2.1 是面向 Windows 11 x64 的稳定同位素混合模型桌面工具。用户在 Univer 中编辑或导入混合样本、来源端元、分馏校正三表，配置 MCMC，调用本机 R、MixSIAR 和 JAGS 采样，再查看只读的后验贡献、收敛诊断和运行参数。工具同时保留独立的本地网页入口。当前处于可构建、可运行的发布候选阶段，已有 0.2.1 安装器及免安装目录，干净系统安装验收仍待完成。

- 前端使用 TypeScript 5.9.3、Vite 7.2.2 和 Univer Sheets 1.5.0。React、React DOM 19.2.0 和 RxJS 7.8.2 在依赖中，应用入口使用 TypeScript 和原生 DOM。
- Electron 45.3.2 复用 Node 内置 HTTP 后端。任务存储采用本地文件，计算由独立 R 子进程完成。electron-builder 26.18.0 生成 Windows x64 NSIS 安装器，R/JAGS 由本机环境或首次安装向导提供。
- 当前模型为所有混合样本共享同一组全局来源比例的基础混合模型，使用 `means` 来源、Dirichlet(1,…,1) 先验、残差与过程误差。输入支持 UTF-8 CSV 和整套 JSON。复杂协变量、随机效应、浓度依赖、Excel 工作簿转换及远程多人服务均未实现。
- 龙岗旱季硝酸盐案例处于数据准备阶段。历史输入核查、文献端元筛选和情景设计已有记录，目标管段实测混合样、完整基准端元和分馏依据仍缺。现有人工示例只用于验证软件流程。

## 文件清单

### 根目录

| 路径 | 用途 |
| --- | --- |
| `README.md`、`DESIGN.md`、`PROJECT_HANDOFF.md` | 总体说明和版本记录、界面规范、当前交接 |
| `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` | 版本及脚本入口、依赖锁、pnpm 构建依赖许可 |
| `index.html`、`vite.config.ts`、`tsconfig.json` | 前端启动页、Vite 和 TypeScript 配置 |
| `electron-builder.yml` | Electron / ASAR / NSIS 打包配置及产物命名 |
| `.gitignore` | 排除依赖、构建和运行产物、日志及本机环境文件 |

### 源码和工具

| 路径 | 用途 |
| --- | --- |
| `src/main.ts`、`src/style.css` | 工作簿与视图入口，处理校验定位、数据集切换、草稿、导入、任务轮询、历史及复跑，附主界面样式 |
| `src/longgang-demo.ts` | 龙岗数据说明弹窗，读取 `outputs/longgang-nitrate-isotopes/` 的 CSV 和来源说明。导出人工三表及含缺测项的实测草稿 |
| `shared/model.mjs`、`shared/data-files.mjs`、`shared/theme.css` | 三表结构、教学样本、MCMC 约束与校验归一化，CSV 解析和导出，主界面与设置页共享主题 |
| `server/index.mjs`、`server/jobs.mjs`、`server/runtime.mjs` | HTTP/草稿/静态文件接口，任务写盘与队列及 R 子进程管理，R/JAGS 查找和运行环境探测 |
| `desktop/main.mjs`、`desktop/main-preload.cjs` | Electron 生命周期、窗口/菜单、启动本地服务，向主界面提供受限安装向导桥接 |
| `desktop/settings.html`、`desktop/settings.css`、`desktop/settings.js`、`desktop/preload.cjs`、`desktop/settings.mjs` | 设置窗口结构、样式、操作、受限 IPC 及设置校验和持久化 |
| `desktop/setup-runtime.mjs`、`desktop/runtime-catalog.mjs` | 运行环境检测、安装下载和校验、库复用，固定版本、官方下载地址与 SHA256 |
| `r/worker.R`、`r/runtime.R` | 单任务三表重校验、MixSIAR/JAGS 拟合、诊断与输出，以及共享的 R 库和包检查 |
| `r/doctor.R`、`r/probe.R`、`r/install.R`、`r/dependencies.R`、`r/reuse-library.R` | 环境和微型采样检查、R 版本探针、安装所需 R 包、依赖清单、复用兼容包 |
| `r/smoke.mjs`、`r/.gitignore` | 直接运行 R worker 的冒烟测试，忽略本地 `r/library/` |
| `scripts/doctor.mjs`、`scripts/run-desktop.mjs`、`scripts/stage-desktop.mjs` | 环境检查 CLI、源码桌面启动、准备打包文件和第三方许可 |
| `scripts/verify-model.mjs`、`scripts/verify-desktop.mjs`、`scripts/verify-bootstrap.mjs` | 真实 HTTP 模型、源码或目录版 Electron 回归、R/JAGS 环境安装与真实模型验证 |
| `tests/api.test.mjs`、`tests/data-files.test.mjs`、`tests/model.test.mjs` | Node 自动测试。覆盖任务 API、草稿、恢复和锁，CSV 导入，三表与 MCMC 校验 |
| `tests/desktop-backend.test.mjs`、`tests/desktop-settings.test.mjs`、`tests/runtime-installer.test.mjs` | 桌面后端/隔离与退出竞态，设置读写，安装器下载校验、兼容性和异常分支 |

### 文档与数据

| 路径 | 用途 |
| --- | --- |
| `docs/getting-started.md`、`docs/web-usage.md` | 桌面用户操作和独立网页/接口使用 |
| `docs/desktop-architecture.md`、`docs/version-audit.md` | 封装与分发决策、Univer 1.5.0 能力和许可核查 |
| `docs/verification.md`、`docs/desktop-validation.md` | 早期网页版、R worker、桌面打包与安装的验证记录 |
| `docs/ui-refinement.md`、`docs/onboarding-validation.md`、`docs/runtime-installer-sources.md` | 0.1.1 界面与可访问性、0.2.0 安装与导入验证、固定下载证据 |
| `templates/mixture.csv`、`templates/sources.csv`、`templates/discrimination.csv`、`templates/mixsiar-template.json`、`templates/填写说明.md` | 可下载的人工三表、整套输入与填表规则 |
| `outputs/longgang-nitrate-isotopes/mixture_nitrate_SYNTHETIC.csv`、`outputs/longgang-nitrate-isotopes/source_nitrate_SYNTHETIC_means.csv`、`outputs/longgang-nitrate-isotopes/discrimination_nitrate_SYNTHETIC.csv` | 应用载入的人工硝酸盐三表，6 个混合样、3 类来源 |
| `outputs/longgang-nitrate-isotopes/nitrate_SYNTHETIC_workbench.json`、`outputs/longgang-nitrate-isotopes/source_nitrate_SYNTHETIC_raw.csv` | 同一示例的整套工作台输入，以及每类 4 条人工端元重复值，用于核对 means 汇总 |
| `outputs/longgang-nitrate-isotopes/source_nitrate_evidence_INCOMPLETE.csv`、`outputs/longgang-nitrate-isotopes/硝酸盐双同位素数据来源与说明.md` | 文献证据草稿与数据来源，供实测填写入口使用 |
| `outputs/longgang-nitrate-isotopes/验证记录.md`、`outputs/longgang-nitrate-isotopes/龙岗硝酸盐端元敏感性分析.md`、`outputs/longgang-nitrate-isotopes/龙岗区其他双同位素参考范围补充检索.md` | 历史导入验证、实测缺口与替换情景、本地数据补检及档案线索 |
| `outputs/longgang-dry-season-mixsiar/source_longgang_dry_demo.csv`、`outputs/longgang-dry-season-mixsiar/mixture_synthetic_demo.csv`、`outputs/longgang-dry-season-mixsiar/数据来源表与导入说明.md` | 旧版氨氮浓度导入演示、测量出处与适用边界。可在 R 版 MixSIAR 读取，现有工作台的同位素字段规则要求 `d` 开头 |

### 本机目录与二进制

| 路径 | 用途及获取方式 |
| --- | --- |
| `.git/` | 本地 Git 元数据。交接前 `master` 无提交、索引无跟踪文件、无配置远程。初始可见清单为 76 个非忽略文件，全部未跟踪。历史阶段依据文档、日志及产物判断，无法从 Git 还原改动作者和提交时间 |
| `node_modules/`、`node_modules/electron/dist/` | pnpm 依赖及 Electron 运行时。用 `pnpm install --frozen-lockfile`、`pnpm run desktop:install-runtime` 恢复 |
| `dist/`、`desktop-stage/` | `pnpm build` 生成前端，`pnpm desktop:stage` 将现有前端、运行所需源码、模板、文档和许可复制到打包暂存目录 |
| `release/MixSIAR-Workbench-Setup-0.2.1-x64.exe` 和其 `.blockmap`、`release/SHA256SUMS.txt` | 当前安装包、块映射、已有校验清单。Windows x64 上执行 `pnpm desktop:dist` 生成安装包。旧版 0.1.0、0.1.1、0.2.0 的安装器及块映射也在 `release/`，需要留存时从现有产物归档，当前 Git 无对应版本提交 |
| `release/win-unpacked/`、`release/builder-debug.yml` | 完整免安装目录与打包诊断，执行 `pnpm desktop:pack` 生成。启动 `release/win-unpacked/MixSIAR Workbench.exe` 时须保留同级依赖。应用在 `resources/app.asar`，R 脚本在同级的 `resources/r/` |
| `r/library/` | 本机项目 R 包库，按使用的 R 次版本恢复，可运行 `Rscript --vanilla r/install.R` |
| `data/jobs/`、`data/desktop-verification/`、`data/new-runtime-verification/` | 独立网页任务目录、隔离桌面回归报告、安装/真实模型验证目录。由相应入口再生成。其他 `data/` 子目录、截图和日志为本机历史证据，取用已有材料前检查输入与路径是否敏感 |
| `%APPDATA%\MixSIAR Workbench\` 或 `MIXSIAR_USER_DATA` 指定目录 | 桌面用户文件。含 `settings.json`、`jobs/`、`r-library/`、`runtime/`、`downloads/`、`desktop.log`、`install-r.log` 等，由应用或向导生成。接续既有任务需保留对应用户目录，迁移前先退出应用并备份 |
| `%LOCALAPPDATA%\IsotopePractice\`、系统或当前用户 R/JAGS 安装目录 | 可能被自动发现的外部依赖。可复用兼容安装，或使用应用向导和 [R 官方 Windows 安装页](https://cran.r-project.org/bin/windows/base/) / [JAGS 官方项目](https://mcmc-jags.sourceforge.io/) 恢复。固定安装器信息见 `desktop/runtime-catalog.mjs` |

## 入口与主要流程

1. **启动。** 桌面由 `desktop/main.mjs` 创建 `server/index.mjs#createApplication`，监听 `127.0.0.1` 的随机端口，加载 `dist/`，由主进程为 API 请求注入启动时生成的令牌。独立网页由同一后端的 CLI 启动，开发模式挂载 Vite 中间件，默认地址 `http://127.0.0.1:3000`。
2. **编辑和保存。** `src/main.ts` 在检查或运行前提交正在编辑的单元格。CSV 由 `shared/data-files.mjs` 读取，前后端都使用 `shared/model.mjs`。草稿以数据集为键，前端保留 localStorage 缓存，同时写入任务目录下 `workbench-draft.json`。服务根据 `updatedAt` 拒绝旧写入，因此桌面更换端口后仍可恢复。首次选择实测填写时，尝试取回最近一条未标记为人工的双同位素硝酸盐历史输入，随后提示核对点位。找不到时载入缺测草稿。
3. **提交和计算。** `POST /api/jobs` 校验输入并按幂等键去重。服务先保存 UUID 目录下的输入、配置与三表，再排队启动 `Rscript --vanilla r/worker.R <任务目录>`。任务目录有独占锁，串行运行，最多 30 个等待任务，每个任务最长 1 小时。重启会把遗留运行中或排队任务标为失败，保留原输入供复跑。
4. **查看和复跑。** R worker 以安全 ID 建模并保存来源名映射，产出 `result.json`、`model.jags`、`fit.rds`、`sessionInfo.txt`、参数、CSV、轨迹和同位素空间 PDF 等。前端读取成功结果生成只读工作簿。历史复跑读取原 `input.json` 生成新任务。排查失败时先读该任务的 `status.json` 和 `run.log`。
5. **准备运行环境。** 桌面设置检查当前路径。向导暂停提交，复用兼容组件或补齐 R/JAGS/包，经真实微型采样和整套教学任务验证后保存设置。向导切换环境会即时生效，手动保存高级路径在下次启动生效。安装过程、候选路径和子进程环境分别见 `desktop/setup-runtime.mjs`、`server/runtime.mjs`。

## 已完成的工作与设计决策

| 里程碑 | 实现与证据 |
| --- | --- |
| 基础网页和真实模型 | `src/`、`shared/`、`server/`、`r/` 实现了三表、校验、异步队列、真实 R/JAGS 和可复现输出。历史记录已验证真实 HTTP、标签映射、同种子复现和结果表只读。Windows JSON 落盘占用使用重试，Vite 忽略运行数据目录。见 `docs/verification.md` |
| 0.1.0 桌面封装，0.1.1 界面精修 | `desktop/` 复用 HTTP 与 R worker，以沙箱、preload 和本地令牌保护桌面 API。共享主题、焦点、方向键、状态播报及减少动效见 `DESIGN.md`、`docs/desktop-architecture.md`、`docs/desktop-validation.md`、`docs/ui-refinement.md` |
| 0.2.0 安装向导与导入 | 固定下载 R 4.5.3 和 JAGS 4.3.2，安装器与缓存均验证 SHA256。按 R 次版本隔离包库，复用兼容依赖，安装后立即切换环境并运行教学模型。CSV/JSON 使用公共校验。此前已在开发机新装私有 R 4.5.3 和包库、复用 JAGS 并运行成功。见 `desktop/setup-runtime.mjs`、`r/install.R`、`templates/`、`docs/onboarding-validation.md` |
| 0.2.1 示例、草稿、复跑 | `src/main.ts` 与 `src/longgang-demo.ts` 支持切换碳氮、硝酸盐、实测填写及导入草稿。切换同步三表及配置，历史记录提供数据集名称和复跑。草稿服务和旧任务兼容在 `server/index.mjs`、`server/jobs.mjs`，过期写入有回归测试。README 及本地回归报告记录 19 项打包目录版验证通过，历史硝酸盐复跑见 README |
| 龙岗数据准备 | 目前有浓度演示归档、人工双同位素三表、文献证据草稿、补充检索和逐类替换设计。现有记录的硝酸盐运行输入来自人工三表，实测情景运行数为 0。见 `outputs/longgang-nitrate-isotopes/` 的验证、来源和敏感性说明 |

旧验证文档中“输入未自动保存”是相应历史版本的限制。0.2.1 的现行行为以 `src/main.ts`、`server/index.mjs`、`tests/api.test.mjs` 和 README 为准。较早文档中的 19、24 或 30 项测试是当时的计数，本次为 31 项。

## 当前状态与下一步

**已完成。** 基础模型闭环、Windows 桌面封装、统一安装向导、自有文件导入、示例切换、草稿保存、历史复跑，以及龙岗资料整理和敏感性分析设计均已有本地实现或文档证据。

**进行中。** 龙岗实测案例等候配对样本、端元统计和分馏依据。软件侧进入发行验收阶段。团队是否正在采样、是否有仓库外实测数据、当前用户实际安装的桌面版本、0.2.1 是否对外发布，均未确认。

| 优先级 | 待办或已知问题 | 相关文件与可执行的第一步 |
| --- | --- | --- |
| P0 · 实测分析 | 取得目标管段旱季混合样并核对候选来源 | 从 `outputs/longgang-nitrate-isotopes/龙岗硝酸盐端元敏感性分析.md` 的采样列表整理数据接收表。先核对是否已有点位、日期、独立配对 `d15N/d18O`、标度、检测方法及同批 NO₃⁻-N。优先补本地生活污水，同时补工业排水与实际入渗地下水 |
| P0 · 桌面发行 | 干净 Windows 11 x64 缺失 R/JAGS、JAGS/UAC 分支未实机验证，安装器签名未配置 | 用全新 VM 快照启动 0.2.1 NSIS 产物，标准用户依次验证授权取消和允许、向导安装、真实模型、重启及日志。证据对照 `docs/onboarding-validation.md`、`electron-builder.yml`，签名方案状态未确认 |
| P1 · 敏感性分析 | B0 输入未齐，W1、W2、G1、I1 均待满足启用条件 | 按 `templates/填写说明.md` 新建实测三表并保留原证据 CSV。确认端元与分馏后，先画校正后的双同位素空间图，核对混合范围、重叠与可识别性，再以 B0 的同一设置逐类替换 |
| P1 · 打包复现 | 暂存脚本覆盖复制，当前目录版 ASAR 有旧静态资源残留 | 读 `scripts/stage-desktop.mjs` 和 `electron-builder.yml`，在全新工作目录按锁文件构建，比较 `dist/index.html` 及 ASAR 资源清单，再运行 `verify:desktop`。完成后更新校验清单 |
| P1 · 交接基线 | Git 无提交和远程，交接目录之外的版本历史未确认 | 先用 `git status --short --ignored=matching` 与 `git ls-files --others --exclude-standard` 复核源码、样例和忽略项，再按项目约定建立初始基线 |
| P2 · 回归与维护 | Univer 内部可访问性问题、大包提示、上游 R 依赖漂移，其他平台与 1/3/4 同位素和上限场景缺少完整验收 | 从 `docs/ui-refinement.md`、`docs/version-audit.md`、`docs/verification.md` 选一个目标场景对照现有测试重跑。诊断或采样改动先从 `tests/model.test.mjs`、`r/smoke.mjs` 和现有示例核对 |

## 运行与验证

源码开发要求 Node.js ≥22.12.0、pnpm 11。打包和安装向导的目标为 Windows 11 x64（build 22000+）。桌面模型需要 64 位 R 4.5/4.6、JAGS 4.x、MixSIAR 3.1.12、rjags、R2jags、coda、jsonlite 及 `r/dependencies.R` 列出的依赖。R 与 JAGS 下载、初次补包和开发依赖安装需要网络。环境已就绪后，本地编辑和计算可离线进行。

```powershell
pnpm install --frozen-lockfile
pnpm run desktop:install-runtime
pnpm run doctor
pnpm desktop
# 已有最新 dist 时可用 pnpm desktop:run

pnpm dev
# 独立生产网页用 pnpm build 后 pnpm start

pnpm test
pnpm build
node r/smoke.mjs
pnpm run verify:model
pnpm run verify:desktop
pnpm desktop:pack
node scripts/verify-desktop.mjs 'release/win-unpacked/MixSIAR Workbench.exe'
pnpm desktop:dist
```

- `pnpm run doctor` 读取当前终端的 R 环境并运行 JAGS 微型采样。独立网页开发如需补包，先安装 R/JAGS，再运行 `Rscript --vanilla r/install.R`，或用实际 `Rscript.exe` 路径执行同一脚本。
- `pnpm run verify:model` 使用 `data/jobs/` 和临时监听端口，运行前先停止使用相同任务目录的网页服务。`node r/smoke.mjs` 使用系统临时目录。`verify:desktop` 使用隔离的桌面用户目录和临时本地调试端口。
- `node scripts/verify-bootstrap.mjs data/new-runtime-verification --new-r` 可能下载并安装私有 R/R 包，缺失 JAGS 时也会进入安装分支。接续验收时应选新隔离目录或 VM；本次交接未执行安装。

| 配置项 | 含义 |
| --- | --- |
| `settings.json` 中的 `rscript`、`rLibrary` | 空值使用自动发现。显式值为实际可执行文件或 R 库根目录的绝对路径。桌面已保存的 `rscript` 优先于 `RSCRIPT` |
| `MIXSIAR_USER_DATA` | 桌面用户数据根目录，必须是绝对路径。测试时可指定独立目录，现有数据不会随设置迁移 |
| `RSCRIPT`、`R_LIBS_USER`、`JAGS_HOME` | Rscript 路径候选、额外 R 库路径、JAGS 目录候选。见 `server/runtime.mjs`。隔离模式用内部 `MIXSIAR_ISOLATED_LIBRARY` 标志 |
| `PORT` | 独立网页模式监听端口，默认 3000。桌面模式由系统分配端口 |
| `ELECTRON_MIRROR`、`ELECTRON_CUSTOM_DIR`、`ELECTRON_BUILDER_BINARIES_MIRROR` | 可选的开发构建下载配置，分别控制 Electron 来源、镜像版本目录和打包工具来源 |

### 本次实际检查（2026-11-24）

| 检查 | 结果 |
| --- | --- |
| 本机版本与环境 | Windows 11 x64 build 22000、Node.js 24.22.3、pnpm 11.25.0。`pnpm run doctor` 通过，实际使用 R 4.6.2、JAGS 4.3.2、MixSIAR 3.1.12、rjags 4.18、R2jags 0.8.9、coda 0.19.4.1、jsonlite 2.0.0 |
| `pnpm test`、`pnpm build` | 31 项通过、0 失败、0 跳过。TypeScript 与 Vite 构建通过，仍有上游 `use client` 和大 chunk 提示，主 JS 约 6.72 MB、gzip 约 1.70 MB |
| `node r/smoke.mjs` | 通过真实采样、同种子复现、Unicode/数字形/含空格来源名、分馏表逆序、非法来源 SD 拒绝、PDF/CSV 产物检查。碳氮教学短链标记 `needs_review`，14 个参数中 6 个需复核、1 个 Geweke 预警 |
| 硝酸盐教学 HTTP 隔离检查 | 用 `shared/data-files.mjs#importTables` 加载人工三表，再调用 `createApplication({ dataDir })` 指向系统临时目录。6 个混合样、3 个来源的真实任务 `succeeded`，贡献均值和约为 1、可信区间顺序正确，`fit.rds`、`model.jags`、`sessionInfo.txt`、来源映射均已写出。任务标记人工，诊断为 `needs_review`。另确认缺测来源草稿被公共校验拒绝 |
| 现有发布产物 | 0.2.1 安装器和目录版主 exe 的 SHA256 均匹配 `release/SHA256SUMS.txt`，安装器 Authenticode 状态为 `NotSigned`。目录版 ASAR 版本为 0.2.1，核对的 115 个应用/前端文件及 9 个外置 R/文档文件与当前源码或新 `dist/` 内容一致。ASAR 和暂存目录各有 7 个当前 `dist/assets/` 未包含的旧静态资源 |
| 清单 | 以 `git status --short --ignored=matching` 和 `git ls-files --others --exclude-standard` 对照源码、文档、样例及忽略目录。交付时清单覆盖全部 77 个非忽略文件（含本文件），内嵌的默认采样参数和证据 CSV 均与源文件一致。构建刷新了被忽略的 `dist/` |

**历史验证，未在本次重跑。** README 和 `data/desktop-verification/25d1177e-b558-4665-9aba-d6cdc773ee35/verification.json` 记录了 v0.2.1 的 19 项目录版桌面检查，包括跨端口草稿、真实计算、导入、退出。旧版 NSIS 装卸与私有 R 安装在各自版本文档中有记录。当前未重建安装器、未对 0.2.1 NSIS 实际装卸或重跑桌面 UI，目录版 exe 的哈希只覆盖该 exe 文件。干净机器、全量科学场景、生产负载及源数据签发状态未验证或未确认。

## 接手所需的关键文本

### 输入契约

来源 `shared/model.mjs` 的 `headers`、`validate` 和 `templates/填写说明.md`。以下为默认列名，三张表第一行分别使用对应列。

```text
mixture         Sample,d13C,d15N
sources         Source,Meand13C,SDd13C,Meand15N,SDd15N,n
discrimination  Source,Meand13C,SDd13C,Meand15N,SDd15N
```

整套 JSON 包含 `isotopes` 字符串数组、`tables`（上述三个键，各为含标题的二维数组）、`config`（五个整数）。支持 1–4 个唯一 `^d[A-Za-z0-9]+$` 字段、2–2000 个混合样、2–20 个来源。来源 SD > 0 且 n 为 2–1000000，分馏 SD ≥ 0，分馏与来源名称一一对应，分馏均值加到来源特征上。数值须有限，缺测、公式和带单位字符串均无法提交。CSV 导入从混合样本表头推导同位素并保留当前采样配置，JSON 导入使用文件配置。

来源 `shared/model.mjs` 的默认值摘录。常规起点见 `src/main.ts`，使用 100000 / 50000 / 50，链数及种子沿用默认值。

```javascript
export const defaultConfig = { iterations: 6000, burn: 3000, thin: 3, chains: 3, seed: 20261116 };
```

采样范围为迭代 100–300000、预热 0–299999、抽稀 1–1000、2–4 链、种子 1–2147483647。还要求预热至少为总迭代的一半并小于总迭代，每链至少保留 10 次。提交校验和诊断阈值分别见 `shared/model.mjs` 与 `r/worker.R`。

### API 和诊断摘要

来源 `server/index.mjs`、`server/jobs.mjs`、`r/worker.R`。

| 接口或字段 | 用法 |
| --- | --- |
| `GET /api/health` | 检查 `runtime.ok`，R 检查可能返回未就绪 |
| `GET /api/draft`、`PUT /api/draft` | 读写 `{ updatedAt, selected, drafts }`。草稿允许暂缺字段值，体积上限 10 MB。数据集键为 `carbon`、`nitrate`、`field`、`imported` |
| `GET /api/jobs`、`POST /api/jobs` | 列出任务或提交 JSON（上限 2 MB）。提交使用 `Idempotency-Key`，同键同输入复用已有任务，同键不同输入返回 409。可提供 `datasetName` |
| `GET /api/jobs/:id`、`/api/jobs/:id/input`、`/api/jobs/:id/result`、`/api/jobs/:id/files/:file` | 查询状态、读取原始提交、读取结果、下载白名单文件 |
| `succeeded`、`convergence.status` | 前者是任务执行结果，后者是采样筛查。对全部监测参数检查经典 PSRF ≤ 1.05 和 coda ESS ≥ 400，标记逐链 Geweke \|z\| > 1.96 及保留抽样不足 1000 次／链。贡献以 0–1 报告，95% 区间为边际后验 2.5%–97.5% 分位数 |

### 龙岗证据草稿与分析设计

来源 `outputs/longgang-nitrate-isotopes/source_nitrate_evidence_INCOMPLETE.csv`，完整摘录。`NA` 表示资料缺失，应用载入实测草稿时显示为空。

```csv
Source,Meand15N,SDd15N,Meand18O,SDd18O,n
Domestic_Septic_Shenzhen_Candidate,7.072,NA,29.642,NA,NA
Industrial_Longgang_Pending,NA,NA,NA,NA,NA
Groundwater_Pingshan_Candidate,NA,NA,NA,NA,NA
```

来源 `outputs/longgang-nitrate-isotopes/硝酸盐双同位素数据来源与说明.md` 和 `outputs/longgang-nitrate-isotopes/龙岗硝酸盐端元敏感性分析.md`，设计摘要。目标示踪量为同一样品的硝酸盐 δ¹⁵N（AIR）与 δ¹⁸O（VSMOW），单位 ‰。生活污水的均值来自深圳某社区化粪池，行政区、季节、双列 SD、配对 n 和标度待核实。坪山枯水期地下水仅有区域范围。氨氮浓度、水分子氧同位素、监测精度和同位素范围均无法代填模型参数。

B0 使用目标管段同期、入管前的可比端元。W1 换深圳社区生活污水，W2 换珠江口生活污水，G1 换坪山枯水期地下水，I1 换珠江口工业排水。每次只换对应来源的双列均值、样本 SD 和有效 n，保持混合样、分馏、先验、误差结构和种子一致。诊断后按来源报告中位数、95% 可信区间和相对 B0 的中位数百分点变化。若要推算水量或氮负荷，还需浓度、流量与相应假设。

# MixSIAR 工作台界面规范

本轮重构升级为面向科研人员的 **三阶段工作流**（`01 数据与配置` / `02 模型运行` / `03 结果与诊断`），采用高对比度冷灰画布与深青绿品牌色板，不引入第三方 UI 框架、在线字体或外部运行时依赖。

## 共享主题（`shared/theme.css`）

`shared/theme.css` 同时被主界面与 Electron 设置页（`desktop/settings.html`）引用。

| 角色 | Token | 值 |
| --- | --- | --- |
| 画布底面 | `--canvas` | `#f6f7f9` |
| 主内容面 | `--surface` | `#ffffff` |
| 次级底面 | `--surface-subtle` / `--soft` | `#eff2f5` |
| 结构描边 | `--border` / `--border-strong` | `#dedfe3` / `#828a94`（≥3:1） |
| 标题 / 正文 / 辅助 | `--ink` / `--text` / `--muted` | `#15171a` / `#24292f` / `#57606a` |
| 品牌主色 | `--teal` / `--teal-hover` / `--teal-soft` | `#0f6258` / `#0b4e46` / `#e7f3f1` |
| 语义状态 | `--success` / `--warning` / `--danger` / `--info` | `#166534` / `#854d0e` / `#a61b1b` / `#1d4f7a` |
| 日志终端 | `--terminal-bg` / `--terminal-fg` | `#14181f` / `#e6edf3` |

- 主卡片圆角 `--radius: 12px`，控件圆角 `--control-radius: 8px`，胶囊圆角 `--pill-radius: 999px`。
- 数字输入、计数徽标、计时器、KPI 卡、诊断表与森林图数值均强制 `font-variant-numeric: tabular-nums`。
- 交互过渡统一 `160ms cubic-bezier(0.4, 0, 0.2, 1)`，并在 `@media (prefers-reduced-motion: reduce)` 下禁用过渡与旋转/呼吸动画。

## 三阶段架构与 Univer 单实例保活

1. **56px 紧凑顶栏**：品牌标识 + 居中三段式胶囊导航（支持 `ArrowLeft`、`ArrowRight`、`Home`、`End`）+ 右侧环境状态胶囊 `#env-pill`（桌面端可点击直达环境设置向导）与 `填写规则` 弹窗入口。
2. **Stage 1 · `01 数据与配置`**：左侧数据工作簿卡片（工具栏 + 精简提示条 + 校验框 + Univer 工作表 + 草稿状态栏）；右侧模型配置卡片（同位素字段与「同步三表表头」+ MCMC 实时预览卡 + 运行按钮与独立错误条）。
3. **Stage 2 · `02 模型运行`**：顶部待提交概要 + 左侧可筛选历史记录（`全部`/`进行中`/`成功`/`失败`）+ 右侧任务详情、诚实每秒计时器与深色 `run.log` 实时日志终端。后台 `runningJob` 轮询与 `selectedJob` 查看完全解耦。
4. **Stage 3 · `03 结果与诊断`**：支持切换历史成功任务，提供「可视化概览」（收敛筛查横幅、4 项极值 KPI、原生无障碍 SVG 95% CI 森林图、可筛选参数诊断表、三组动态实有产物下载）与「只读结果工作表」双子视图。
5. **Univer 单实例离流保活**：页面仅维护一个 `#sheet-host` 与一套 `createUniver` 实例；切离 Stage 1 时移入顶层 `#sheet-offstage-park`（`.is-offstage` + `inert`），切回 Stage 1 零重建瞬时恢复。

## 响应式与无障碍

- `≥1520px` 宽屏侧栏 `356px`；`921px–1120px` 紧凑双栏（侧栏 `304px`），保障 Electron `1000×720` 默认窗口零横向溢出；`≤920px` 自动切换单栏堆叠。
- 仅状态跃迁文本与校验框使用 `aria-live="polite"`，每秒计时器与日志终端不设 `aria-live`。
- 所有表单配置错误立即设置 `aria-invalid="true"` 并在编辑或切换后清除；三个原生 `<dialog>`（`#import-dialog`、`#guide-dialog`、`#longgang-demo`）关闭时自动归还焦点。

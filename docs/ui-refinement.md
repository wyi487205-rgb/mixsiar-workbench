# 0.1.1 界面精修与验证

日期：2026-11-17。基于现有 Electron / 原生 TypeScript / CSS / Univer 1.5.0 实现，不引入组件框架或外部字体。保持表格输入、模型参数、真实 R/JAGS 计算、任务历史、下载和结果只读逻辑。

## 实施与审查

- 使用 Impeccable 4.9.2 的现有产品界面精修原则，保留绿色品牌，统一标题、正文、辅助说明、控件和间距。
- 新增 `shared/theme.css`，主界面与桌面设置共用；没有新增面向用户的配置。
- Web Design Guidelines 独立审查，规则源为 `vercel-labs/web-interface-guidelines/command.md`，核实 SHA `3eb3a212b7b89493922ea418489d4c6f67ae8bd5`。
- 辅助文字、警告、运行及失败文字的静态颜色计算均超过 4.5:1。已有绿色的用途及模型事实文案保留。
- 补齐视图 tabpanel 关联与方向键、Home、End，校验失败聚焦错误列表；刷新按钮增大，增加 hover / active / disabled、aria-busy 与减少动效；轮询不再重复更新相同的状态内容。
- 修正审查发现的当前任务高亮滞后：选择任务后立即同步 aria-current，无需等待任务完成。
- Impeccable 手动扫描本轮改动文件返回 `[]`；未启用自动 hook。设计扫描不代表完成全部可访问性认证。

## 实际验证

| 检查 | 结果 |
| --- | --- |
| 原有 Node 自动测试 | 24/24 通过，包含非法输入、幂等、隔离、执行失败及桌面安全/关闭行为 |
| TypeScript / Vite 生产构建 | 通过；保留上游 use-client 与大 bundle 提示 |
| 源码桌面真实采样 | 通过，任务 `57d57bc1-fc11-49dd-81bb-e145661b12fb`，约 12.14 秒 |
| 最终目录版 exe 真实采样 | 通过，任务 `f2cf8070-b1af-4e87-8f75-58acf2077411`，约 10.71 秒 |
| 桌面配置与安全回归 | 缺少 R 路径时打开设置，真实 IPC 检查/保存、重启生效、未授权 API 403、正常退出释放锁均通过 |
| 新增键盘及反馈回归 | 错误项焦点、输入/结果方向键与 End 切换、tabpanel 名称、按钮忙碌状态复原均通过 |
| 网页预览真实采样 | 任务 `50b2cdd0-9561-4273-b940-4d9c021eee83` 成功，结果显示三个来源及诊断警告 |
| 响应式观察 | 1440×1000、1000×720、768×900、390×844 预览已观察；390px 时页面 scrollWidth 与视口同为 390px |
| 设置页布局 | 在浏览器直接读取实际 HTML/CSS，600×650 观察；此模式没有 Electron IPC，页面正确显示接口不可用提示 |
| axe 4.12.1 | 自有侧栏 0 个违规；设置页 0 个违规；完整主界面仍有 5 类 Univer 内部问题，见下文 |

目录版验证使用独立用户目录，不修改已安装程序的任务和设置。默认教学短链仍显示 `needs_review`，没有宣称已收敛或适合科学推断。

预览服务第一次测试因测试启动参数给了相对任务目录而失败；修正为绝对目录后真实采样成功。该失败由界面清楚展示，应用后端代码没有因此修改。

## 验证边界

- 完整主界面的 axe 报告仍包含 Univer 1.5.0 内部的 `aria-allowed-attr`、`aria-roles`、`button-name`、`landmark-unique`、`tabindex`。本轮不修改 node_modules 或升级表格依赖，不能称整个应用已通过 WCAG。
- 原生窗口 UIA 读取超时，设置窗口随后关闭、主窗口处于最小化；本轮未取得可靠的原生窗口截图。实际桌面运行和 IPC 由隔离 Electron 回归验证，尺寸外观由浏览器预览验证。
- 未更改 Windows 系统缩放；不同视口不等于真实 125%/150% DPI 全覆盖。未验证其他操作系统。
- 低高度窗口允许页面纵向滚动；不承诺所有参数及运行按钮始终在首屏。表格在窄网页中保留内部横向滚动。
- 原有输入草稿不自动保存、配置错误定位仍统一进入同位素输入等限制保留；本轮没有扩展草稿持久化或数据接口。
- 本轮新 NSIS 安装包与目录版共用已验证的应用代码；安装器生成后不自动覆盖正在使用的旧版，更新前请保存草稿并关闭软件。旧版安装过程证据见 `desktop-validation.md`。

## 复现

```powershell
pnpm test
pnpm build
pnpm desktop:stage
pnpm exec electron-builder --config electron-builder.yml --win --x64 --dir
node scripts/verify-desktop.mjs 'release/win-unpacked/MixSIAR Workbench.exe'
pnpm exec electron-builder --config electron-builder.yml --win nsis --x64
```

界面规则见根目录 `DESIGN.md`。两个 skill 位于开发者全局 Codex 技能目录，是开发辅助工具，不是终端用户运行依赖。

# Windows 桌面封装与运行边界

本次以现有 Windows x64 开发环境为交付目标，保留 Univer 1.5.0、TypeScript/Vite、Node 原生 HTTP 服务和 R/MixSIAR/JAGS 计算链路。桌面入口采用 Electron，不增加另一套业务前端或模型实现。实际安装、启动、采样和配置验证结果见[桌面验证记录](./desktop-validation.md)。

## 方案选择

现有后端已经使用 Node 的 `http`、`fs`、`child_process`，并通过本机 Rscript 运行模型。Electron 主进程自带 Node，可以直接复用这些模块和已有任务队列；渲染进程加载同一份 Vite 生产页面。相较于引入 Rust/Tauri 工具链及 Node sidecar，此方案改动集中在桌面生命周期和打包配置，界面、数据格式与模型算法保持一致。

项目精确固定 Electron **45.3.2** 和 electron-builder **26.18.0**。官方发行表列出 Electron 45.3.2 对应 Chromium 156.0.8078.100、Node 24.22.2，满足项目 Node ≥22 的代码要求；最终运行版本以已安装程序的 `process.versions` 为准。[Electron 官方发行表](https://releases.electronjs.org/releases/stable)，[electron-builder 官方发布包元数据](https://registry.npmjs.org/electron-builder/26.18.0)。

## 进程与文件关系

```text
Windows 桌面快捷方式 / 应用 exe
    └─ Electron 主进程（自带 Node）
         ├─ 启动既有 HTTP 服务：127.0.0.1:系统分配端口
         │    ├─ 读取打包后的前端静态资源
         │    ├─ 校验三张表、管理任务和状态
         │    └─ 启动本机 Rscript → MixSIAR → JAGS
         ├─ BrowserWindow：显示原有 Univer 界面
         └─ 设置窗口：Rscript 与 R 包目录配置、环境检测

应用安装目录/resources/
    ├─ app.asar                前端、桌面与Node业务代码
    └─ r/                      外部R可读取的模型/检测/安装脚本

用户数据目录/
    ├─ settings.json           桌面运行环境设置
    ├─ jobs/<UUID>/            每次运行的输入、模型、日志、结果
    └─ r-library/              此应用可使用的私有R包目录
```

R 脚本使用 electron-builder 的 `extraResources` 复制到 `resources/r`，而不是仅放在 `app.asar` 内。ASAR 是 Electron 的虚拟归档，外部 Rscript 不能把其中路径当作普通文件系统读取。`extraResources` 的目标正是应用资源目录；该行为已对照安装的 app-builder-lib 26.18.0 发布包类型声明核实。[官方文件配置说明](https://www.electron.build/contents)。

桌面任务写入 `app.getPath('userData')` 下的可写用户目录，不能写入安装目录，避免普通用户权限、升级覆盖和研究数据混放问题。`MIXSIAR_USER_DATA` 可在启动前改为另一个绝对路径，便于测试隔离和数据目录迁移。程序关闭时需要结束其拥有的后端服务和R计算进程；运行中退出的确认及中断任务状态应由桌面生命周期统一处理。[Electron app API](https://www.electronjs.org/docs/latest/api/app)。

## 独立启动的准确含义

安装包自带 Electron/Chromium/Node、网页资源、Node后端和R脚本。最终用户无需启动终端、运行 pnpm、另开浏览器或预先手动运行网页服务。

安装包**不包含完整 R、JAGS 和全部 R 包**。执行模型仍需本机可用的64位R、JAGS 4.x以及MixSIAR 3.1.12等依赖；已有 IsotopePractice 环境可被检测并复用，其他机器需安装或在设置中指定路径。缺少这些依赖时应显示环境未就绪，不能把软件界面能启动当成模型可运行。

依赖已安装后，表格编辑、任务提交、真实采样、结果查看均在本机进行，不需要云后端或互联网。首次下载依赖、安装R包、开发安装npm包或打开官方文档需要网络。应用并不提供自动更新或远程计算服务。

## 本地服务与渲染隔离

服务仅监听 `127.0.0.1`，使用系统分配端口，避免依赖固定3000端口和已启动的网页版服务。桌面应用为API请求附加一次性会话令牌，后端检查令牌；渲染器不获得任意系统命令执行或文件系统访问接口。窗口关闭时服务不应残留为另一个手动启动要求。

渲染器使用 `nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`。设置页仅通过有限的预加载桥调用路径选择、环境检查和保存设置；主进程需要验证IPC消息来源。主窗口应限制跨来源导航及新窗口，仅把可信文档链接交给系统浏览器。这些是封装本地网页时的必要权限边界，不改变模型输入规则。[Electron 官方安全建议](https://www.electronjs.org/docs/latest/tutorial/security)，[45.3.2 WebPreferences 定义](https://github.com/electron/electron/blob/v45.3.2/docs/api/structures/web-preferences.md)。

## 安装包与许可范围

Windows打包采用NSIS。`oneClick:false` 提供向导式安装，`allowToChangeInstallationDirectory:true` 可允许选择目录。`perMachine:false` 与向导式安装组合仍可能提供“当前用户/所有用户”的模式选择，因此不能仅凭该字段宣称安装永远无需管理员；应以最终配置和安装测试为准。卸载时是否保留用户数据同样应由实际NSIS配置明确说明。[NSIS 官方说明](https://www.electron.build/nsis)。

Electron和electron-builder采用MIT许可；Univer仍按原先核实的Apache-2.0开源包使用；MixSIAR仍为GPL-3。封装没有授予商业Univer功能，也没有增加`.xlsx`文件转换能力。分发时应保留随包提供的许可证和第三方通知，R/JAGS和R包另按各自许可分发。[Univer版本与许可核查](./version-audit.md)。

## 文档核查边界

核查日期为2026-11-16。官方文档部分旧`.html`地址返回404，个别固定源码读取超时；使用了可访问的官方文档及实际安装的固定版本npm发布包类型声明补充核查。以上架构说明本身不代表安装器或完整桌面闭环已经验证，验证结论必须由实际运行记录给出。

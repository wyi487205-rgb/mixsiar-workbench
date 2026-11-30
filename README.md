# MixSIAR Workbench

在 Windows 上整理稳定同位素数据、运行本机 R/MixSIAR/JAGS 贝叶斯混合模型，并查看来源贡献、可信区间和收敛诊断。工作台提供类似 Excel 的编辑界面，支持 CSV/JSON 导入、草稿、历史复跑和结果导出。

## 下载并安装

**[下载 Windows x64 安装程序](https://github.com/wyi487205-rgb/mixsiar-workbench/releases/latest/download/MixSIAR-Workbench-Setup-x64.exe)** · [发布记录与 SHA-256](https://github.com/wyi487205-rgb/mixsiar-workbench/releases)

1. 在 **Windows 11 x64** 上运行安装程序，从开始菜单打开 **MixSIAR Workbench**。
2. 在工作台点击 **安装 / 检查环境 → 一键安装并验证**。首次需要联网，向导会检查并按需安装兼容的 R、JAGS 和 R 包，然后运行真实的教学模型。
3. 点击 **导入自有数据与下载模板**，导入混合样本、来源端元和分馏校正三张 UTF-8 CSV，或导入一套 JSON。检查输入后运行模型。

安装包包含 Electron，运行时不需要另外安装 Node.js。当前安装包未做代码签名。可在 PowerShell 中运行 `Get-FileHash .\MixSIAR-Workbench-Setup-x64.exe -Algorithm SHA256`，与同一发布页的 `SHA256SUMS.txt` 核对。

- [中文入门](docs/getting-started.md)
- [输入字段与 CSV 模板](templates/填写说明.md)
- [硝酸盐双同位素示例及数据来源](outputs/longgang-nitrate-isotopes/硝酸盐双同位素数据来源与说明.md)

硝酸盐示例使用珠三角 A2 参考端元和六条模拟混合样。用于研究时，请核对端元的适用条件和采样收敛诊断。应用在本机保存工作数据，可通过 **软件 → 打开任务目录** 查看已提交的结果。

## 从源码启动

需要 Git 和 Node.js **22.12 或更高版本**。在终端执行：

```sh
git clone https://github.com/wyi487205-rgb/mixsiar-workbench.git
cd mixsiar-workbench
npm ci
npm run desktop
```

在 Windows 11 x64 上，从源码启动也可以使用应用内的环境向导。启动本地网页模式可执行 `npm run build` 和 `npm start`，然后打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。网页模式的 R/JAGS 设置见 [网页使用说明](docs/web-usage.md)。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行输入校验、数据集、任务和 HTTP 接口测试 |
| `npm run doctor` | 检查可用的 R、JAGS、MixSIAR，并执行微型采样 |
| `npm run desktop:pack` | 生成 Windows x64 免安装目录 `release/win-unpacked/` |
| `npm run desktop:dist` | 生成 `release/MixSIAR-Workbench-Setup-x64.exe` |

## 贡献与许可

请阅读[贡献指南](CONTRIBUTING.md)、[行为准则](CODE_OF_CONDUCT.md)和[安全问题报告说明](SECURITY.md)。工作台自有源码采用 [GPL-3.0](LICENSE)。第三方许可存放在 [licenses/](licenses/)，R、JAGS 和 MixSIAR 由各自的发布渠道提供。采用 MixSIAR 方法发表研究时，请参阅其引用说明。[MixSIAR 上游项目](https://github.com/brianstock/MixSIAR)

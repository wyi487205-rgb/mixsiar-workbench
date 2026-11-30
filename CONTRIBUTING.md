# 贡献指南

- 在 GitHub Issues 中搜索已有讨论。报告问题时，附上工作台版本、Windows 版本、复现步骤、预期行为及实际结果。涉及建模时，附上 R/JAGS/MixSIAR 版本和可公开的最小示例。
- 修改代码时，先执行 `npm ci`。提交 PR 前执行 `npm test` 和 `npm run build`。涉及模型运行时，再执行 `npm run doctor` 并运行对应教学示例。
- PR 中说明改动原因、验证结果以及对现有数据或工作流程的影响。提交前请从日志和附件中移除令牌、真实研究数据及个人信息。

安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

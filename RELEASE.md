在同一个任务中切换 Codex、Claude Code 和 Antigravity，保留每个工具的模型选择、任务约定和可编辑的交接摘要。

### 下载

| 平台 | 选择文件 |
| --- | --- |
| Windows x64 | `windows-x64-setup.exe` |
| macOS Intel / Apple Silicon | `macos-universal.dmg` |
| Linux x64 | `linux-amd64.deb` 或 `linux-x64.AppImage` |

请从下方 Assets 下载对应的完整安装包。首次使用需安装并登录一个原生 CLI。打开「设置 → Agent 配置」，先检测启动。主动测试连接会消耗模型额度。

### 这一版可以试什么

- 任务看板在底部展开，可并排查看对话，重启后恢复布局和草稿。
- 从 Git 图、行归属或大窗左右对比回看变更。同目录任务并行时，可选择在独立 Git 工作树中开启新任务。
- MCP 问题集中处理。完成任务自动归档，也可用 `/archive` 手动分阶段，用 `/history` 查看历史。
- 按任务和项目查 Token 用量，设置输入提醒。Ctrl + Shift + P 搜索命令和已启用的插件指令。

### 升级与已知限制

从 0.1.x 升级请先备份工作区、结束任务和终端、退出旧版，再手动安装。测试版允许在设置中检查后续签名更新，Linux deb 使用系统包管理器升级。请核对 `SHA256SUMS` 和 `SOURCE.txt`。更新包使用 TernDock 专用密钥签名。Windows 没有 Authenticode 发行证书，macOS 使用临时签名，未做 Developer ID 签名和公证，系统可能阻止启动。

这是公开测试版。Windows 桌面回归使用模拟 CLI。macOS 和 Linux 尚未完成真实桌面全流程验收。原生账号、模型可用性和用量由各 CLI 与服务商决定。Antigravity 暂不自动挂载任务 MCP。本地数据及备份未加密。

[使用说明](https://github.com/Xiao-Yang6666/TernDock#readme) · [反馈问题](https://github.com/Xiao-Yang6666/TernDock/issues/new/choose)

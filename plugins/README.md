# TernDock 插件

每个插件是一个文件夹，至少包含 `plugin.json`。插件目录默认位于当前用户的应用数据目录下的 `plugins` 文件夹，也可以在设置中改成其他路径。

## Manifest

```json
{
  "id": "acme.inbox",
  "name": "需求收件箱",
  "version": "0.1.0",
  "description": "从 webhook 读取需求并显示在看板中",
  "kind": "panel",
  "capabilities": ["panel", "webhook", "read_workspace"],
  "command": ""
}
```

插件能力必须显式声明。当前版本只发现和启用 manifest，不会自动执行 `command`，后续插件运行时会继续沿用这个权限边界。插件来自第三方时请先检查源代码，尤其是 `execute`、`network`、`read_workspace` 和 `write_workspace` 能力。

## 设计原则

- Agent、收件箱、Webhook、Git 服务和界面都作为插件能力演进。
- 核心只负责任务、对话、权限、设置和生命周期。
- 插件状态写入 TernDock 设置，不混入对话上下文。
- 插件不能默认读取工作区或访问网络。

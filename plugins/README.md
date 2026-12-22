# TernDock 插件

每个插件是一个文件夹，至少包含 `plugin.json`。插件目录默认位于当前用户的应用数据目录下的 `plugins` 文件夹，设置页会显示实际位置。

## 内置插件

[Git 历史与行归属](git-history/plugin.json) 随应用编译，保留 ID `git-history`。界面入口在 `ui/git-history.js`，底层只读查询在 `src/git_history.rs`。设置中的开关同时控制入口和后端调用。停用插件不会关闭核心的工作区 Git 操作。外部清单不能覆盖该 ID，也不会因声明相同能力而获得内置命令的执行权限。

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

插件能力必须显式声明。当前支持 `kind: prompts` 配合 `composer` 能力，详见 [代码审查示例](review-prompts/plugin.json)。每个插件可提供 8 条、每条至多 500 字符的纯文本快捷指令，菜单最多展示 16 条。用户点击后只插入草稿。其他类型只展示清单，`command` 不会执行。插件来自第三方时请先检查源代码，尤其是 `execute`、`network`、`read_workspace` 和 `write_workspace` 能力。

## 设计原则

- Agent、收件箱、Webhook、Git 服务和界面都作为插件能力演进。
- 核心只负责任务、对话、权限、设置和生命周期。
- 插件状态写入 TernDock 设置，不混入对话上下文。
- 插件不能默认读取工作区或访问网络。

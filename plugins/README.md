# TernDock 插件

## 安装与启用

1. 右键任意一侧的窄工具栏，选择「管理插件」，查看插件目录。也可以从左下角设置进入「任务与插件」。
2. 将 [example-panel](example-panel) 整个文件夹复制到该目录，使清单位于 `plugins/example-panel/plugin.json`。插件目录默认在应用数据目录下。
3. 重新打开设置，勾选「项目备忘」，保存后点击左上方的书本图标。外部插件默认关闭。

## 注册侧栏入口

在 `plugin.json` 中声明 `sidebar`。同一插件只有一个入口。插件提供默认位置，用户可以右键图标移动或恢复默认位置。用户选择按插件 ID 保存在本机，不修改清单。

```json
{
  "id": "example-panel",
  "name": "项目备忘",
  "version": "0.1.0",
  "description": "显示团队约定的检查步骤。",
  "kind": "panel",
  "capabilities": ["panel"],
  "sidebar": {
    "side": "left",
    "group": "top",
    "icon": "book",
    "order": 10,
    "content": "提交前检查\n\n1. 查看 Git 更改。\n2. 运行项目测试。"
  }
}
```

| 字段 | 作用 | 省略时 |
| --- | --- | --- |
| `side` | `left` 左侧或 `right` 右侧 | `right` |
| `group` | `top` 上组或 `bottom` 下组 | `bottom` |
| `order` | 同组插件按整数升序排列，同值按名称排序 | `0` |
| `icon` | `book`、`code`、`git`、`review`、`search`、`terminal`、`box`、`bot`、`plugin` | `plugin` |
| `content` | 面板正文，按纯文本显示并保留换行 | `description` |

- `kind: "panel"` 的插件声明 `sidebar` 后显示文本面板。旧版未声明该字段的面板仅在设置中列出。上下组决定图标在工具栏中的位置，点击后在对应侧展开内容。
- `kind: "prompts"` 配合 `composer` 能力，可在面板中提供快捷指令。未声明 `sidebar` 的旧指令插件默认出现在右下。每个插件最多 8 条，每条最多 500 字符，点击只插入当前草稿。启用后，可以按 Ctrl + Shift + P，按插件名或提示词内容搜索并插入指令。详见[代码审查示例](review-prompts/plugin.json)。
- 清单最多 64 KiB。ID 最长 80 个字符，可用 ASCII 字母、数字、点、下划线和短横线。名称和版本不能为空。请使用唯一且稳定的 ID。
- 外部插件使用声明式内容，HTML 和脚本按纯文本处理。`command` 不会执行，声明能力不会自动获得网络或工作区访问权限。

## 内置 Git 插件

[Git 历史与行归属](git-history/plugin.json) 随应用编译，保留 ID `git-history` 和类型 `builtin`。入口默认位于右下，点击后打开底部提交图。界面在 `ui/git-history.js`，只读查询在 `src/git_history.rs`。停用后关闭历史面板及后端查询，仍可使用右上角的 Git 更改面板。外部清单不能覆盖该 ID。

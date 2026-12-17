# TernDock

一个对话就是一个任务。在同一个窗口里切换 Codex、Claude Code 和 Antigravity，并用看板跟踪进度。

## Windows 快速开始

1. 解压整个便携包，把 `TernDock.exe` 和 `WebView2Loader.dll` 放在一起。需要 Microsoft Edge WebView2 Runtime。
2. 安装并登录至少一个原生 CLI。Windows 会在 PATH 的绝对路径中查找 `codex.exe`、`claude.exe`、`agy.exe`，以及 npm 全局目录下 Claude Code 的原生可执行文件。首页右下角显示检测结果，不验证登录或额度。
3. 打开 TernDock，点「新对话」或具体工具，选择**受信任**的项目目录。Enter 发送，Shift + Enter 换行，Ctrl + K 搜索，Ctrl + N 新建。关闭标签不会中止任务。
4. 一轮结束或停止后，在输入框左下角切换工具。点开交接栏可预览、修改或清空即将随下一条消息发送的内容。切回原工具会尝试恢复它的会话。若原生会话过期，可在对话右上角「…」重新建立会话。
5. 看板上的「执行中」由真实进程驱动。回复、失败或中断后进入「待跟进」。手动标记完成或拖动非运行卡片，点击卡片回到对话。

## 工作台

- 左边按项目展开对话。在项目行点加号即可再开一个对话。顶部搜索或 Ctrl + K 可快速筛选。
- 中间用标签切换对话。Ctrl + O 打开项目，Ctrl + Shift + B 切换到任务看板。
- 输入框下方分别选择工具和模型。每个对话为每种工具单独记住模型，切回时恢复。选择「默认模型」会省略 --model，由 CLI 决定实际模型。Codex 读取本地模型目录，Claude 读取 `~/.claude/settings.json` 和 `modelPicker.options`，并合并环境变量模型。模型发现延迟到工作台打开后后台执行，不阻塞首次打开。也可以自定义模型 ID，可用性取决于本机 CLI 和账号。
- 右侧项目文件单击后在中间只读预览。按 Esc 或点当前对话标签返回，不影响草稿。点击文件旁的 @ 仅插入相对路径。预览不会把文件内容发给模型。支持 UTF-8 文本、Markdown 预览和源码切换，以及 5 MiB 以内的 PNG、JPEG、GIF、WebP。文本和差异最多显示前 768 KiB 或 10,000 行。
- 右侧 Git 管理显示当前项目范围内的分支和变更，需在 PATH 中安装 Git。点击已暂存或未暂存文件查看差异，未跟踪文件显示内容。用 + 暂存单个文件，用 − 取消暂存。右上角刷新 Git 和文件列表。单次最多展示 500 个变更，重命名按删除和新增分别列出。不会自动提交或推送。
- 底部状态栏的设置可以启用或停用 Agent、指定可执行文件、指定默认模型、配置更新仓库和更新通道。设置保存在应用数据目录，不写入项目。
- 插件目录位于应用数据目录的 `plugins` 文件夹。插件通过 `plugin.json` 声明 ID、能力和版本，设置中可以启用或停用。当前版本只发现和管理 manifest，不会自动执行第三方命令，后续运行时会继续沿用显式能力授权。示例见 `plugins/README.md`。
- 拖动侧栏边界调宽。Ctrl + B 切换左侧栏，Ctrl + Alt + B 切换右侧栏。宽度和显示偏好会保存在本机，窄窗口一次优先展示一侧。

## 边界

- 使用非交互 CLI。Codex 采用 `exec --json` 和 workspace-write，Claude 使用 `-p` 和 stream-json，Antigravity 使用 stream-json 输入输出。没有额外调度模型或后台摘要。原生 CLI 仍按各自账户与配置消耗额度。当前没有内嵌登录和交互授权弹窗，遇到受限操作可能需要回到 CLI。
- TernDock 交接的是同一对话最近最多 6 条用户和助手消息的节选。首次交接长对话时另带最初需求。切回原工具只补上次成功后新增的节选。交接不复制模型内部状态，不自动判断代码或测试是否依然有效。请确认接收工具可以查看这些内容。清空交接不会抹掉已有原生会话。
- Claude Code 和 Antigravity 在同一个对话、工具和模型组合下复用常驻的 stream-json 进程，连续发送不会重复加载插件和配置。切换工具或模型、重置会话、停止执行时会释放对应进程。Codex 继续使用原生 `exec resume` 恢复会话。原生 CLI 仍可能等待网络响应，TernDock 已缓存 PATH 中的工具定位，并把本地模型发现移出发送路径。
- 本地记录在 Windows 的 `%APPDATA%\app.terndock.desktop\workspace.sqlite`，未加密。删除本地对话不会删除原生 CLI 历史或文件修改。并行对话若使用同一目录，会共享文件，请避免同时修改同一处代码。停止不回滚。
- 更新检查读取配置中的 GitHub Releases 仓库，点击后打开发布页。安装包由 `.github/workflows/release.yml` 在 Windows、macOS 和 Linux 三个平台构建。签名更新和后台静默安装需要后续配置发布密钥，目前不会自动替换正在运行的程序。
- 收件箱、Webhook 与分拣留给后续插件。当前插件系统只包含 manifest 扫描、能力声明和启用状态，不依赖 TernTTY。

## Agent 任务工具（MCP）

TernDock 内置一个轻量 MCP stdio 服务，让 Agent 可以读取和更新任务状态，并把需要用户确认的问题放入右侧「待确认问题」。服务不启动 Tauri 窗口，直接复用同一个 SQLite 工作区。

```powershell
TernDock.exe --mcp "$env:APPDATA\app.terndock.desktop\workspace.sqlite"
```

提供三个工具 `terndock_list_tasks`、`terndock_update_task` 和 `terndock_ask_question`。Agent 通过 MCP 更新状态后，看板和右侧问题区会在重新进入工作区时读取最新数据。回答问题后，答案会写回数据库，后续插件可以把它注入下一轮提示词。

## 开发

Rust 2024、Tauri 2、SQLite、原生 JS 和 CSS。安装 Node 20+、稳定版 Rust 与 Tauri 桌面构建依赖。Windows 可用 PowerShell 运行下列命令，首次运行会在缺少依赖时执行 npm ci。

```powershell
.\dev.ps1 run
.\dev.ps1 test
.\dev.ps1 release
```

常规开发环境也可用 `npm ci`、`npm run dev`、`npm run release`。前端资源嵌入二进制，修改 UI 后需重建。Windows 测试脚本用 Edge 跑前端测试，再用隔离的 WebView2、SQLite 和模拟 CLI 做桌面测试，不使用真实模型。桌面测试只对调试版开放，测试工具只放在 target/smoke。

配色、飞行线和图标构建方式改编自 [TernTTY](https://github.com/Xiao-Yang6666/TernTTY)。TernDock 使用独立的燕鸥停靠图标。

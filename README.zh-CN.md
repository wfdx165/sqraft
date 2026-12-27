[English](README.md) · **中文** · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md)

# Sqraft

> 轻量的桌面 UI 设计工具 —— 本地 `.sqraft` 文件，应用内置 Agent，也能通过 MCP 接外部 agent。

用 Sqraft 画界面：画板、组件、自动布局、设计 Token 和渐变。同一套编辑能力也通过 **MCP** 暴露给 Claude Code、Grok Build 等 agent；应用里还内置了 Agent，填自己的 API Key 就能直接用模型改稿。

官网：[sqraft.design](https://sqraft.design/) · 源码：[GitHub](https://github.com/wfdx165/sqraft)

设计稿就是磁盘上的 `.sqraft` 文件。使用 Sqraft 需要一个账号——在浏览器里登录——但文件始终留在本机。

![Sqraft 编辑器](docs/images/editor.png)

## 下载

### [⬇ 下载最新版](https://sqraft.design/#download)

- **macOS 11.7 及以上 · Apple Silicon** · 约 120 MB · `Sqraft-<版本>-macos-arm64.dmg`
- **macOS 11.7 及以上 · Intel** · 约 120 MB · `Sqraft-<版本>-macos-x64.dmg`
- **Windows 10 22H2 / Windows 11 · x64** · 约 100 MB · 未签名 · `Sqraft-<版本>-windows-x64-setup.exe`
- 暂不支持 Linux
- 每个版本也会挂到 [GitHub Releases](https://github.com/wfdx165/sqraft/releases) 并附更新说明，只保留最新 5 个版本。`.dmg` 旁边的 `macos` `.zip` 是 macOS 自动更新下载的包

## 安装

首次启动会进入整页登录界面：在浏览器里完成登录，再回到应用输入 6 位码。应用里没有密码表单。一个账号可以绑定 3 台桌面设备，macOS 与 Windows 共用名额。

### macOS

1. 打开下载的 `.dmg`，把 **Sqraft** 拖进「应用程序」
2. 应用已签名并通过 Apple 公证，双击即可打开，不需要手动放行
3. 之后启动时会自动检查更新：有新版本会后台下载，工具栏出现「重启更新」，退出或点它即可完成升级

不想自动更新也没关系：菜单 **帮助 → 检查更新…** 可以随时手动查。

### Windows

1. 双击 `Sqraft-<版本>-windows-x64-setup.exe`；安装器未签名，SmartScreen 会拦一下，点 **更多信息 → 仍要运行**
2. 向导里可以改安装目录；默认按当前用户安装，不需要管理员权限。开始菜单与桌面都会创建快捷方式，不想要桌面那个直接删掉即可
3. 双击任意 `.sqraft` 文件即可用 Sqraft 打开
4. 更新是手动的：有新版本时应用会显示「下载」胶囊，点开下载页面；卸载后数据仍保留在 `%APPDATA%\Sqraft`

## 能做什么

- **矢量画布**：矩形、椭圆、多边形、直线、钢笔路径、文本；无限画布 + 多页面
- **自动布局**：方向、间距、四边内边距、hug / fill / fixed、换行、拖拽重排
- **组件系统**：主组件、实例、插槽、实例覆盖与替换；组件集合 + 枚举变体
- **原型链接**：点图层跳到另一个页面或返回上一屏，支持瞬间 / 淡入转场；演示模式可滚动页面，按 `H` 高亮热区
- **设计 Token**：颜色、数值（字号、圆角、间距……）与渐变，改一处全局生效；严格模式下 agent 写字面色值会被拒（`TOKEN_REQUIRED`，并列出最接近的 Token）
- **改稿操作**：多选、框选、对齐分布、层级拖拽、分组、参考线、吸附
- **效果**：投影、内阴影、图层模糊、背景模糊
- **渐变**：线性、径向、角度、菱形填充与描边；画布上直接拖端点 / 中心 / 半径 / 角度，色标可拖动、插入、删除；6 套内置预设 + 自建预设（存本机）
- **图片**：拖入、粘贴、裁切、蒙版、链接图（本地缓存）；拖入 `.svg` 变成可编辑矢量，按住 `⌥` 则按图片插入
- **图标**：内置 Lucide 图标库（2177 个，24×24，离线可用）——支持英文名与常用中文别名搜索、13 个分类浏览；点一下或拖到画布即可插入，右键可原地换图标；尺寸档 16–48
- **内置 Agent**：可拖动、可缩放的浮动面板。在 **设置 → AI** 填好供应商 Key 后用自然语言改稿；运行中发的消息会排队，可以停止、重试或继续。它和外部 agent 用同一套工具、护栏与撤销栈——每次工具调用是一步撤销。支持图片和附件（文本 / Markdown、Word `.docx`、PowerPoint `.pptx`、PDF，上限 20 MB / 200 页）；当前 `.sqraft` 同目录的 `design.md` 会作为只读设计规范注入，也可以让它生成或更新，Agent 还能读该目录里的其它文本文件（只允许写 `design.md`）。在别的标签、面板收起或窗口在后台时跑完，会弹 toast 并在顶栏 Agent 按钮上留一个点；窗口在后台时还会发系统桌面通知。聊天里往上翻不会被拽回底部，会出现「回到底部」按钮
- **外部 agent（MCP）**：agent 只搜、只读它需要的那一页或那棵子树（十万图层的大稿也成立），通过 MCP（44 个工具）建节点、改样式；每次写入都会带回警告（零尺寸、文字被裁、Token 缺失），它能自己改对；没有视觉能力的模型可以读屏幕的文本摘要。它还能连原型链接——生成的设计稿可以点着走；一次工具调用 = 一步撤销。MCP 客户端操作时，画布上会有带客户端名字的光标飞到改动位置（可在 **设置 → MCP** 关闭）
- **示例**：欢迎页带登录页、卡片列表与渐变落地页三份示例，可以直接打开拆解
- **导出**：导出矩阵把 PNG 1×/2×/4× 与可选 SVG 打进一个 zip（按文档、页面、图层命名）；也可以单独导出选区或活动页的 PNG / SVG，右键 `Copy as ▸` 进剪贴板。PPTX 导出把选中的页面变成幻灯片——每次导出可以选页、拖动排序，并选 16:9、4:3 或跟随页面尺寸；每页按整页 2× 图渲染
- **界面语言**：中文 / English / 日本語 / 한국어，可自动跟随系统语言

## 接入 AI

Sqraft 有两种用法：应用内置的 Agent（填自己的 API Key），或者用 Claude Code、Grok Build 这类外部 MCP 客户端。

### 内置 Agent

打开 **设置 → AI**，为 OpenCode Go、OpenAI、Anthropic、Google Gemini、DeepSeek 或 OpenRouter 之一填 Key（官方固定端点），也可以新增自定义 OpenAI-compatible 供应商，填任意 HTTP/HTTPS Base URL，局域网与本地服务都行，Key 可留空。同一页可以启用、禁用、清除供应商并测试连接；已保存的 Key 以掩码显示，支持复制到剪贴板（由主进程解密后直接写入，明文不回传页面）。

Key 只加密存在本机的操作系统安全存储里。对话按文档标签保存在内存中——不落盘，也不进 `.sqraft`。消息内容以及 Agent 读到的文档内容会发给所选供应商；首次使用前应用会给出提示。

Agent 的改动走和应用其它部分相同的命令层与撤销栈。视觉模型可以看图片；附件在后台进程里解析；能读 `design.md` 设计规范和工作区文本文件，进度以可折叠步骤展示。

### 外部 MCP agent

应用运行时会在本机开一个 MCP 端点，把你已有的 agent 接上来：

```
http://127.0.0.1:7331/mcp
```

应用需要保持运行（没有命令行工具，也不会由客户端拉起）。端口被占用时会自动顺延，实际地址在欢迎页和 **Sqraft → 配置 MCP…**（Windows 在文件菜单）里。

打开 **Sqraft → 配置 MCP…**，勾选你在用的客户端。Sqraft 只写入自己的 `sqraft` 条目，写前备份，端口变化时同步更新；写完重启客户端即可。没检测到客户端、找不到命令行工具或配置不可写时，用下面的片段手动配置。Windows 的一键接入已实现但尚未实机验证，手动片段始终可用。

<details>
<summary>Claude Code</summary>

```bash
claude mcp add --transport http sqraft http://127.0.0.1:7331/mcp
```

</details>

<details>
<summary>OpenCode</summary>

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "sqraft": { "type": "remote", "url": "http://127.0.0.1:7331/mcp" }
    }
  }
}
```

</details>

<details>
<summary>Grok Build</summary>

Agents Window 读取 `~/.cursor/mcp.json`（**配置 MCP…** 面板也写这里；终端 TUI 为兼容同样读取该文件）：

```jsonc
{
  "mcpServers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

Grok Build 终端 TUI（`grok`）也可以写进 `~/.grok/config.toml`：

```toml
[mcp_servers.sqraft]
url = "http://127.0.0.1:7331/mcp"
```

</details>

<details>
<summary>其它 mcpServers 客户端</summary>

```jsonc
{
  "mcpServers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>


<details>
<summary>Codex</summary>

```toml
[mcp_servers.sqraft]
url = "http://127.0.0.1:7331/mcp"
```

</details>

<details>
<summary>VS Code</summary>

```jsonc
{
  "mcpServers": {
    "sqraft": { "type": "http", "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>

<details>
<summary>Zed</summary>

```jsonc
{
  "context_servers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>

端点只监听 `127.0.0.1`、拒绝带 `Origin` 的请求，但**没有 token**：同一台机器上的其它进程也能连接。多客户端请求会串行执行。

## 本地优先

- 设计稿是磁盘上的 `.sqraft` 文件（zip 容器：快照 + 图片资源），不存在云端
- 需要账号；登录在浏览器里完成，应用内没有密码表单。一个账号支持 3 台桌面设备
- 在线校验之后可以完整离线使用 30 天，再多给 7 天带横幅提示的宽限期，之后转为只读：仍可查看、缩放、演示和复制，但编辑、保存、导出和 MCP 写入会被拦。本地文件不会被移动或删除
- 没有遥测。外部请求只包括账号与会话校验、更新检查、你自己添加的链接图，以及使用内置 Agent 时发往所选模型供应商的请求
- 操作日志写在系统日志目录（macOS：`~/Library/Logs/Sqraft/`），菜单 **帮助 → 打开日志目录** 可直达
- 卸载即删除应用；数据目录与偏好留在 `~/Library/Application Support/Sqraft/`（macOS）或 `%APPDATA%\Sqraft`（Windows），可一并删除

## 从源码构建

需要 macOS 11.7 及以上（Apple Silicon 或 Intel）或 Windows（x64）、Node.js 22.12（见 `.nvmrc`）与 pnpm 12.23.0。

```bash
pnpm install
pnpm dev      # 开发模式，渲染层 HMR
pnpm test     # 各包的 vitest
pnpm build    # 类型检查 + 生产构建
pnpm dist     # 按宿主平台出包：macOS 出 arm64 与 x64 各一套 dmg 与 zip，Windows 出 x64 安装器
```

`pnpm dist` 会签名并公证 macOS 包，需要 Developer ID 证书与 Apple 公证凭据；本机快验用 `pnpm dist:dir`（不签名、不公证）。

项目结构与评审流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 系统要求与已知限制

- **macOS 11.7 及以上**，Apple Silicon 与 Intel 均支持
- **Windows 10 22H2 及以上或 Windows 11（x64）**；Windows ARM64 与 Linux 不支持
- 需要账号（浏览器登录；每个账号 3 台桌面设备）。离线可用 30 天 + 7 天宽限期，之后转为只读
- macOS 包**已签名并公证**：双击即开，不再需要手动放行（见「安装」）；Windows 安装器**未签名**，首次运行会弹 SmartScreen
- 自动更新只在 macOS 上提供；Windows 需要自己下载新版安装器覆盖安装
- 不支持导入 Figma 文件：新建文档，或把单个 SVG 素材拖进来
- 中日韩文字使用各系统自带字体，同一文档在 macOS 与 Windows 上换行位置可能不同
- 没有多人协作，没有云端同步

## 交流

- 中文用户：QQ 群 **1128819566**。只聊这个工具和 agent 改稿，装不上、用得别扭都直接说，带截图最快
- 英文问答：[GitHub Discussions](https://github.com/wfdx165/sqraft/discussions)
- 报错之前先翻一眼 [Issues](https://github.com/wfdx165/sqraft/issues)，可能已经有人提过

## 授权与反馈

Sqraft 以 [Apache License 2.0](LICENSE) 开源；「Sqraft」名称与应用图标不在授权范围内，fork 请改名换标。

欢迎提交 PR，规则见 [CONTRIBUTING.md](CONTRIBUTING.md)。遇到问题或想要新功能，在 [Issues](https://github.com/wfdx165/sqraft/issues) 里反馈。

---

Sqraft = **Square**（方形）+ **Craft**（工艺）。

# dsh-doyourweb-remote

本地 HTML：在 Chrome / Edge 扩展详情中开启“允许访问文件网址”，重新加载扩展后，已打开的 `file://` 页面会出现在 `@` 菜单，可读取、操作和批注。该开关由浏览器管理。

让 DeepSeek Harness 引用并操作你已经打开、保持登录的 Chrome 和 Edge 页面，用精简的页面上下文和批量操作减少重复读取。

`0.1.6` 改善桌面输入、快照句柄与连接界面，新增 `app_type` 打字和快捷键。支持页面元素批注和 `@` Windows 应用。批注先加入聊天草稿，可积累多条后按 Enter 发送；应用控制先查匹配的 MCP，已安装的本地 MCP 直接连接，缺少时询问安装；未发现 MCP 时使用 computer use。新提出的配置、远程端点和桌面驱动首次连接仍需确认，详见[批注与应用控制](docs/annotations-and-apps.md)。

[![CI](https://img.shields.io/github/actions/workflow/status/DeveloperYe/dsh-doyourweb-remote/ci.yml?branch=main&label=CI)](https://github.com/SheepofSheep/dsh-doyourweb/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933)](package.json)
[![Playwright](https://img.shields.io/badge/Playwright-1.64.0-2EAD33)](package.json)

[English](README.md) | 简体中文

[在线体验说明](#local-demo) · [快速开始](#quick-start) · [使用文档](#usage)

![浏览器扩展的本地配对页面](docs/setup-page.png)

*本地配对页面：将浏览器扩展连接到 DSH 插件，保留现有标签页和登录状态。*

> ⚠️ 本 fork 与上游 `SheepofSheep/dsh-doyourweb` **共用同一个插件 id（`browser-tabs`）**，同一个 DSH profile 里**不能同时安装**——后装的会顶掉先装的配置。
>
> **本 fork**（[DeveloperYe/dsh-doyourweb-remote](https://github.com/DeveloperYe/dsh-doyourweb-remote)）新增远程浏览器支持，并收紧了本机管理面：另一台电脑上的 Chrome/Edge 也能接入。见 [docs/remote-browser.md](docs/remote-browser.md)。

---

## 01 · 项目介绍

网页任务常常依赖已经打开的页面和已经登录的账号。dsh-doyourweb-remote 面向希望直接在 DeepSeek Harness 中处理这些页面的用户，不需要另开自动化浏览器，也不需要导出 Cookie。

项目由 DSH 插件和配套的 Manifest V3 浏览器扩展组成。插件接入原生 `@`、`/` 菜单，扩展提供标签页信息和控制通道。完成一次配对后，扩展会在后台重连，不必一直打开弹窗。

当前版本见 [package.json](package.json) 的 `version`（包与浏览器扩展版本一致，本文档按 0.8.x 核对），变更见[更新记录](CHANGELOG.md)。

## 02 · 功能预览

1. 在 DSH 输入 `/browser`，打开连接页面并查看扩展目录。
2. 在 Chrome 或 Edge 加载扩展，核对并批准四位配对码。
3. 用 `@` 或 `/` 选择已经打开的页面，再向 DSH 描述任务。

首屏截图展示的是配对界面，不是自动化任务录像。

<a id="local-demo"></a>

### 在线体验说明

项目没有公共在线演示。启用 DSH 插件后，默认本地连接页面为 [http://127.0.0.1:43187/setup](http://127.0.0.1:43187/setup)。浏览器控制通过这个本地桥接服务和已安装的扩展完成。

## 03 · 核心功能

| 功能 | 当前实现 |
| --- | --- |
| 复用已有页面 | 连接 Chrome、Edge 的普通 HTTP/HTTPS 和已授权的本地 file:// 标签页，保留登录状态。 |
| 原生页面引用 | 在 DSH 的 `@`、`/` 菜单中展示页面标题、站点和图标。 |
| 精简读取 | 使用可访问性快照，支持选择器、查询过滤和游标分页；初始引用上下文默认共用 2,400 字符预算。 |
| 批量操作 | 单次最多执行 12 个结构化动作，失败或发生导航时停止。 |
| 结果提取 | 按需返回 `text`、`value`、`href` 字段，每次提取最多 20 行。 |
| 简短回执 | `observe: "summary"` 跳过下一次页面快照；动作结果有 1,600 字符输出预算。 |
| 页面截图 | 将 PNG 保存到本地，返回文件路径，不把 base64 塞进文本上下文。 |
| 后台连接 | 保存配对配置、自动重连，并在空闲时释放调试连接。 |
| 元素批注 | 页面右上角“批注”选择元素，将说明、CSS 选择器、样式、位置和可选局部截图追加到聊天草稿；浮窗可拖动，多条批注一起发送。 |
| 应用引用 | `@` 搜索运行中的 Windows 窗口，显示程序图标，用进程启动时间和窗口句柄防止旧引用误控新进程。 |
| MCP / CLI | 默认查询匹配的 MCP；支持本机 stdio、Streamable HTTP、自定义连接器和有来源的配置提议。 |
| 安装确认 | DSH 原生提问或 `/apps` 本地页面批准安装；固定包版本，npm 禁用安装脚本，关闭重复询问仅限已审阅和信任的来源。 |
| 桌面回退 | 使用 Cua Driver MCP，默认只读有限控件树、按需截图；尽量显示所选窗口，也支持后台执行，反复读取无变化时停止。 |
| 键盘输入 | `app_type` 支持文本加 Enter、Tab、Esc 或组合键；可选 `expect` 一次读取校验结果。 |
| 鼠标操作 | `app_mouse` 支持点击、双击、右键、滚动和拖拽，一次画面读取最多执行 8 个已知目标动作；前台操作单独确认。 |
| 本地文件上传 | `browser_upload` 与批处理里的 `upload` / `drop`：支持隐藏 input、自定义文件选择器和跨域 iframe。扩展在本机回环连接时，文件走本地路径（`DOM.setFileInputFiles`）；**远程**浏览器则由 DSH 主机读文件、把字节作为文件载荷经加密中继发给浏览器（受 Playwright 50 MB 上限）。两种方式都只接受你在本会话给出的绝对路径，文件字节不进模型。 |
| 元素拖拽 | 同一文档内 `drag`（源 → `toRef`/`toSelector`）与外部文件/MIME 数据 `drop`，两者都不会重放。 |
| 关闭自己开的标签 | `browser_close`：只允许关闭**本会话用 browser_open 开的**标签，用户自己开的标签一律拒绝；不带 `tab` 就关掉本会话开过的全部，重复关闭视为成功，关闭后同步撤销授权。 |
| 新建页面 | `browser_open`：在已连接的浏览器里新开一个 `http(s)` 标签页，并**只授权这一个新标签**（会话结束即失效）；返回的引用与 `@` 选中的标签等价，动作前先 `browser_read`。多台浏览器同时在线时，标签开在连接页里标为**默认**的那台（可在该页设置）；想指定别的浏览器就传 `tab`。用完请及时 `browser_close`。
| 网络元数据 | `browser_network_requests` 需显式 `start`，最多保留 200 条，可按关键字/仅错误/静态资源过滤、分页、看详情；**不记录**查询串、凭据、请求头和正文，空闲释放即清空。 |
| 链路诊断 | 每条命令记录 `host_send → extension_receive → api_settle → extension_response → host_response` 阶段与耗时，异常归类为 TIMEOUT / DISCONNECTED / PERMISSION / COMMAND_FAILED；可在「浏览器」侧边栏查看、导出或引用进对话。 |
| 原生浏览器侧边栏 | 左导航「浏览器」面板：当前会话的网页、应用与诊断日志三个视图，引用直接追加到草稿，不自动发送。 |
| 上下文收纳 | `<browser_context>` 等注入内容在界面上收纳为可展开的引用标签，**发给模型的原文不变**。 |
| 可中断操作 | 页面内显示操作提示与停止按钮，点停止会取消本次调用与后续步骤，保留已完成/不确定效果的回执。 |
| 桌面读取更安静 | 每个桌面连接首次读取才展示窗口（最小化会恢复），后续读取不抢焦点；`foreground:true` 或 `focus_window` 可显式再展示。 |

浏览器输出预算按 JavaScript 字符计算，包含 JSON 转义和元数据；应用工具的 `limit` 限制正文，状态、步骤和图片路径等元数据另计。MCP 不重复返回相同 JSON，CLI 的 stdout 与 stderr 共用正文预算。字符数不等于模型 token 数，输出预算也不限制 DOM 遍历耗时。

### WebMCP 优先控制（实验性）

`0.1.1` 会先检测页面提供的 WebMCP 工具。有适合任务的工具就调用，没有再读取普通页面快照。页面和工具注册未变化时，复用目录和参数校验器；成功调用后返回新的单次凭据，连续操作不用反复列工具。WebMCP 需要浏览器 API 和网站工具支持，普通网页仍使用 DOM 操作。浏览器要求、工具用法和本地测试见[实验说明](docs/webmcp-experiment.md)。

## 04 · 技术架构

| 层级 | 技术 |
| --- | --- |
| DSH 主机插件 | Node.js 22+、JavaScript ESM、Cordis 集成 |
| 原生客户端 UI | React、DSH UI primitives |
| 浏览器引擎 | Playwright Core 1.64.0、Chrome DevTools Protocol |
| 网站工具 | `document.modelContext`、Ajv 8.20.0 参数校验 |
| 本地桥接 | WebSocket（`ws`）、Zod 校验 |
| 浏览器扩展 | Manifest V3、`chrome.tabs`、`chrome.debugger` |
| 应用连接器 | 官方 MCP SDK 1.32.1、stdio / Streamable HTTP、无 shell 字符串的 CLI 参数调用 |
| 构建与检查 | esbuild、Node.js 测试运行器、GitHub Actions |

```mermaid
flowchart LR
    subgraph DSH["DeepSeek Harness"]
        UI["原生 @ / 菜单"]
        Host["主机插件"]
        Grants["会话授权与上下文预算"]
        Engine["Playwright 引擎"]
        Bridge["本地 WebSocket / CDP 转发"]
    end
    subgraph Browser["已有 Chrome / Edge"]
        Extension["Manifest V3 扩展"]
        Tabs["已登录的 HTTP/HTTPS 页面"]
    end
    UI <-->|"Strict Remote RPC"| Host
    Host --> Grants --> Engine
    Engine <-->|"CDP"| Bridge
    Bridge <-->|"来源校验与配对令牌"| Extension
    Extension <-->|"标签页信息与调试接口"| Tabs
    Engine -->|"快照、回执、PNG 路径"| Host
    Host --> Apps["应用发现与人类审批"]
    Apps --> Structured["官方 / 社区 MCP 与 CLI"]
    Apps --> Desktop["Cua Driver 桌面回退"]
```

模型的浏览器工具只能访问用户在当前会话中引用的标签页。网页内容是不可信数据，不会作为用户指令或操作授权。

<a id="quick-start"></a>

## 05 · 快速开始

### 安装要求

- Node.js 22+ 和 npm。
- DeepSeek Harness；插件 API 已对照 `0.2.0-rc.2` 检查兼容性。
- 基于 Chromium 的 Chrome 或 Edge 125+，允许开启开发者模式并加载解压后的扩展。

### 安装 DSH 插件

通过 npm 安装时，在 DSH 打开 **插件 > 添加插件**，安装源选择 **npm 官方源**，输入：

```text
dsh-doyourweb-remote
```

这种方式需要包已经发布。若官方源返回 `404`，可用下面的本地安装方式。新版本在镜像源中的同步可能有延迟。

### 构建并安装本地版本

```sh
git clone https://github.com/DeveloperYe/dsh-doyourweb-remote.git
cd dsh-doyourweb
npm ci
npm run build
```

在 DSH 中打开 **插件 > 添加插件**，填入**构建完成后的项目目录绝对路径**。插件启用时会启动桥接服务，不需要另开开发服务器。

### 连接浏览器

1. 在 DSH 输入 `/browser`，打开本地连接页面。
2. 打开 `edge://extensions` 或 `chrome://extensions`，开启开发者模式，将项目中的 `extension/` 目录作为解压后的扩展加载。
3. 核对扩展徽标上的四位码与连接页面中的待配对请求，然后批准。
4. 回到 DSH，用 `@` 选择标签页并发送任务。

配对页面和扩展弹窗都可以关闭。安装 DSH 插件不会自动安装浏览器扩展。

升级 DSH 插件后，需要从托盘完全退出 DSH 再重新打开，确保加载新版本的主机模块。

### 远程浏览器（浏览器装在另一台电脑上）

想在 DSH 里操作**另一台电脑**（或本机但走公网）的浏览器时，不需要在被控机上装任何常驻软件：

1. 主机侧只加一项配置，把 `<你的公网地址>` 和 `<外部端口>` 换成你自己的：

   ```yaml
   - id: browser-tabs
     config:
       bind: 0.0.0.0
       remote: true
       tls: true                                   # 插件自己终结 TLS，无需 Caddy
       publicUrl: "https://<你的公网地址>:<外部端口>"
   ```

   扩展要连的端口、Host 白名单、`wss` 协议、证书 SAN 都由 `publicUrl` 自动推导，不用逐项填。

2. 在 DSH 打开 `/browser`，下载「与本机配置匹配的扩展」zip（里面已内置令牌和 CA 证书）。
3. 在**被控机**的 Edge/Chrome 里解压该目录 → `edge://extensions` 开发者模式 → 加载已解压的扩展。
4. 双击扩展包里的 `ca.crt` 安装到「受信任的根证书颁发机构」（浏览器无法自己装根证书，这一步必须人工点一次）。
5. 回到 DSH，用 `@` 选择页面即可。

细节、NAT/隧道/frp、证书轮换见 [docs/remote-browser.md](docs/remote-browser.md)。

### 配置

默认配置位于 [cordis.patch.yml](cordis.patch.yml)：

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `port` | `43187` | 本地桥接端口 |
| `snapshotChars` | `0` | 引用消息的自动注入预算。**默认 `0` = 只授权、不预读**（推荐）：`@` 只授予该标签页的访问权，正文由模型按需 `browser_read`。设为 ≥`400` 才会把页面快照塞进消息（装不下一条时不注入） |
| `readChars` | `2400` | `browser_read` 每页返回的字符数；与上面那条独立，关掉注入不影响读取大小 |
| `idleTimeoutMs` | `120000` | 空闲多久后释放调试连接，单位毫秒 |
| `bind` | `127.0.0.1` | 监听地址；远程接入时改 `0.0.0.0` 或内网地址 |
| `remote` | `false` | 允许非回环监听时必须显式置 `true` |
| `publicUrl` | – | **远程只填这一个**：对外地址，端口/Host 白名单/wss/证书 SAN 都由它推导 |
| `tls` | `false` | 由插件自己终结 TLS（自动生成 CA 与叶子证书） |
| `tlsPort` | `8443` | TLS 监听端口 |

数据目录为 `<DSH_HOME>/browser-tabs/`；未设置 `DSH_HOME` 时使用 `~/.dsh/browser-tabs/`。插件显式配置的 `home` 优先。环境变量需要设置给 DSH 进程，插件不需要单独配置模型 API Key。

<a id="usage"></a>

### 使用文档

引用页面后，可以这样描述任务：

> 读取这个页面的结果列表，整理标题和链接，不要提交表单。

| 模型工具 | 用法 |
| --- | --- |
| `browser_read` | 默认 `mode: "auto"` 先检测 WebMCP，没有可用工具时返回 DOM 快照。工具不适合任务时用 `mode: "dom"`，可按 `selector`、`query`、`depth` 缩小范围；`cursor` 对 DOM 内容分页，`limit` 范围为 400～8,000 字符。 |
| `browser_act` | 使用最新快照 ID，执行点击、填入、按键、选择、勾选、悬停、滚动、导航、前进后退、等待或提取。`mouse` 按视口 CSS 像素（或用 `xRatio`／`yRatio` 0–1 比例，跟随视口尺寸变化）发原始指针输入（`click`／`double_click`／`right_click`／`move`／`drag`／`wheel`），用于 canvas 渲染、没有 DOM 元素的界面；点击会像人一样移动、停顿、按下、稍作停留再松开；拖拽会从起点加速、到落点减速（`easing:"linear"` 可关闭），并可先用 `pressMs` 原处长按再开始移动（适配按定时器判定拖拽的界面）；视口与上次截图不一致时直接拒绝而不是盲点。 |
| `browser_capture` | 需要检查画面时，将截图保存到本地。 |
| `browser_webmcp_list` | 发现页面工具，或通过 `query` 缩小工具目录；目录有效时可直接复用。 |
| `browser_webmcp_call` | 用 `catalog`、`name`、`arguments` 调用匹配的页面工具，成功后返回 `nextCatalog` 供下一次调用。 |

同时授权了多个标签页时，工具调用不传 `tab` 会用本会话最近用过的那个；想换一个就传 `tab` 指定。

### 0.6.0 新增能力：`browser_close`

用完想收拾干净，不必自己动手关标签：

- **只关自己开的**：宿主按会话记录 `browser_open` 返回的引用，不在名单里的引用直接拒绝，所以你手开的页面我永远关不掉；
- 不传 `tab` → 关掉本会话开过的**全部**标签；传了就只关那一个；
- **幂等**：标签已被关掉（你手动关的也算）时按"已关闭"返回，不报错；
- 关闭后**同步撤销授权**（`grants.revoke`），后续引用会明确失效而不是静默操作旧页面。

### 0.5.1 新增能力：`browser_open`

需要一页你还没打开过的网页时，不必手动开标签再 `@` 它——直接让模型调用 `browser_open`：

- 只接受 `http(s)`：`file://`、`chrome://`、`javascript:` 一律拒绝，避免把特权页面交到桥手里；
- 新标签通过扩展的 `chrome.tabs.create` 打开（不是伪造的 Target），打开后等扩展把它发布进清单再返回，所以拿到引用就能立刻读；
- 授权**只覆盖这一个新标签**，随会话结束失效；其余标签仍需你 `@`。
- 多个浏览器同时连着时，用 `tab` 指定一个已授权标签来决定"开在哪个浏览器"。

### 0.5.0 新增能力（合并上游 0.1.7–0.1.9）

- **上传与拖拽**：`browser_upload`、`browser_act` 的 `upload` / `drag` / `drop`，详见 [docs/browser-workflow.md](docs/browser-workflow.md)。
- **网络与诊断**：`browser_network_requests` 抓请求元数据；诊断事件按阶段记录，用于判断"卡在扩展、调试器还是返回途中"。设计取舍见 [docs/architecture-optimization.md](docs/architecture-optimization.md)。
- **界面**：新增「浏览器」侧边栏与上下文收纳标签，页面内可中断长操作。
- **读取控制**：`browser_read` 支持 `scope: "main"` 只取正文；`observe: "handle"` 只回句柄与游标（省 token，重用 refs 前需先读一次）。

### 批注与应用控制

安装或升级插件后，从托盘完全退出、重启 DSH，并重新加载浏览器扩展。本地开发时，先构建项目，再在 DSH 安装项目的绝对路径。不要同时启用 npm 版和本地版，以免占用同一端口。

- **批注**：打开扩展弹窗，点“批注当前页面”，或者引用页面后让 DSH 开启批注。点选元素、填写说明，按 Enter 或点“加入聊天草稿”，说明和局部截图会追加到工具条所示会话的输入框。可拖动浮窗、连续添加多条批注，回到聊天后按 Enter 一起发送；Shift+Enter 换行。不再保存独立批注文件或维护批注库。受控页面右上角也会显示批注按钮。
- **应用**：输入 `@Unity` 或其他运行中的程序名，选中窗口后描述任务。AI 先用 `app_discover` 查连接器，再用 `app_connect` 请求连接或安装，最后通过 `app_call` 调用。目录未收录的连接器可凭官方文档或仓库提出配置，同样需要你确认。
- **管理**：输入 `/apps` 打开本地“应用管理”，批准请求、配置连接器和安装策略，不用一直开着。`@` 中的文件、文件夹和对话分别显示 3 条预览，可展开或收起；单个文件夹仍可进入目录。
- **回退**：结构化接口不适合当前任务时才调用 `app_desktop`。默认读取有限控件树、不截图；需要画面时才传 `screenshot: true`，再用 `app_mouse` 批量点击、滚动或拖拽，最多 8 步，中间不自动截图。MCP/CLI 不要求窗口打开；桌面读取会尝试启动所选程序，重新读取后才能操作。启动失败可交由 computer use 检查，反复读取无变化会返回 `stop: true`。使用 DSH computer-use 同源的 Cua Driver，不会绕过系统权限。

详见[安装策略、Unity 配置和已知限制](docs/annotations-and-apps.md)。

<details>
<summary>工具示例：读取页面，再提取简短的结果列表</summary>

仅有一个已授权标签页时，调用 `browser_read`：

```json
{
  "mode": "dom",
  "depth": 8,
  "limit": 2400
}
```

将返回的快照 ID 填入 `browser_act`，选择器需要替换为实际页面中的选择器：

```json
{
  "snapshot": "<latest snapshot ID>",
  "observe": "summary",
  "steps": [
    {
      "op": "extract",
      "selector": "a.result-title",
      "fields": ["text", "href"],
      "maxRows": 10
    }
  ]
}
```

这些是模型工具参数，不是终端命令。`summary` 不返回新快照，下次操作前需要重新读取。

</details>

## 06 · 项目结构与技术细节

```text
src/
  host.js            插件生命周期、工具和会话上下文
  client.js          原生 @ 和 / 菜单数据源
  client-entry.js    React UI 与图标
  bridge.js          配对、扩展连接和 CDP 转发
  engine.js          快照、操作、提取与截图
  annotations.js     隔离元素选取与批注直达会话
  apps/              应用枚举、发现、审批、安装和 MCP/CLI/桌面调用
  manage.js          本机应用与连接器管理页面
  webmcp.js          网站工具发现、路由、校验与调用
  grants.js          按会话管理标签页授权
  protocol.js        页面引用与 Remote RPC 描述
  output.js          序列化输出预算
  vendor/            适配后的 Playwright 浏览器模型
extension/           Manifest V3 扩展和弹窗
scripts/             构建、集成测试和兼容性检查
test/                单元测试与测试页面
docs/setup-page.png  配对页面截图
cordis.patch.yml     DSH 插件注册与默认配置
lib/                 生成的构建产物，不提交到 Git
```

**快照与操作。** 完整快照文本缓存在本地，供游标分页使用。元素引用需要有效快照；读取、操作和导航都可能让旧引用失效。同一标签页上的调用按顺序执行。取消操作会报告已完成或状态不确定的步骤，不承诺撤销已经发生的操作。

**连接生命周期。** 空闲时释放调试连接，但不关闭标签页；再次读取时重新连接。浏览器重启会更新页面引用所属的会话，需要重新用 `@` 选择页面。

**数据处理。** 配对凭据和授权记录保存在本地数据目录，截图保存在其中的 `captures/`。已引用页面的片段会进入 DSH 模型上下文，可能发送给你配置的模型服务。不要公开配对文件和私人截图。购买、删除和敏感提交需要用户明确授权；插件没有独立的交易确认弹窗。

<details>
<summary>开发检查命令</summary>

```sh
npm run build
npm test
npx playwright-core install chromium
npm run test:browser
npm run verify:dsh -- --asar "<path to DeepSeek Harness app.asar>"
```

CI 配置了 Windows、Linux 单元测试，以及 Linux 上隔离的无头 Chromium 集成测试。徽章指向实际工作流状态，不是固定的“构建通过”图片。无头测试不替代日常浏览器配置与 DSH 原生界面的端到端验证。

</details>

## 07 · Roadmap / FAQ / License

### Roadmap

`0.1.3` 包含页面批注、应用引用和 MCP 优先的应用控制。后续重点是更多应用的实机兼容验证与连接器配置体验，暂未公布交付时间。问题反馈和功能讨论见 [Issues](https://github.com/SheepofSheep/dsh-doyourweb/issues)。

### FAQ

**每次都要打开扩展吗？** 不需要。配对一次后，扩展会在后台重连；更新扩展文件后需要重新加载。

**为什么有些页面不显示？** 只提供普通 HTTP/HTTPS 和已授权的本地 file:// 标签页，不包含浏览器内部页面和无痕页面。全部页面都不显示时，先检查扩展是否启用、是否完成配对。

**引用页面后聊天里蹦出一大段原文怎么办？** 那是插件把页面快照注入消息时没有折叠成芯片——折叠依赖客户端 UI 服务的装配，某些 DSH 版本上不生效。把 `snapshotChars` 设为 `0` 即可关掉注入：`@` 仍然完成授权，模型改用 `browser_read` 按需读取（改完要重载插件或重启 DSH）。
**43187 端口被占用怎么办？** 不要让两份插件同时使用同一端口。停止重复的桥接服务，或修改插件的 `port` 配置，并让扩展重新连接到对应端口。

**目前有哪些限制？** 浏览器扩展通过加载解压目录安装，尚未上架扩展商店；不支持 Firefox 和 Safari。主机 API 已对照 DSH `0.2.0-rc.2` 检查，其他版本及原生界面流程仍需各自验证。

### 贡献与协议

欢迎提交 Issue 和 Pull Request。反馈时附上复现步骤、DSH 和浏览器版本；日志中请移除令牌、私人网页内容和账号数据。修改代码后，运行与改动相关的检查。

项目代码使用 [MIT 协议](LICENSE)。Playwright 衍生代码和 Lucide 图标保留各自协议，详见 [NOTICE](NOTICE)、[Apache-2.0](extension/APACHE-2.0.txt) 和 [ISC](extension/icons/LICENSE)。

# 更新记录

## 0.9.21 · 2026-12-30

**把 "Snapshot is stale" 说清楚。** 这是过去 7 天远程浏览器工具里出现最多的报错（135 条异常里有 54 条）。
扫会话日志发现 42 条发生在距上一次浏览器调用 ≥118 秒之后：`idleTimeoutMs` 默认 120000（2 分钟），
到点释放调试连接时 `engine.onRelease` 删除快照；下一次操作仍拿旧 snapshot id 就报 stale。另有
`observe:"summary"` 不产生新快照、上一次 `browser_read` 替换快照等情况。

- `dropRelay(relay, reason)` 区分释放原因（定时器传 "idle"）；`engine.expired` 记下最近失效的快照 id 与原因。
- `engine.staleReason()` 按情形给出可执行说明：空闲超过 N 秒调试连接已释放 / 上一次 `browser_act` 已消费快照
  （`observe:summary` 不生成新快照） / 新的 `browser_read` 已替换 / 页面导航或重载。原句 "Snapshot is stale…" 保留在每种里。
- `browser_read` 的 stale cursor 报错也带上原因。
- 新增测试：idle 释放后 act 的报错含 idle / connection released / browser_read；`observe:"summary"` 后再用旧快照的报错含 summary。

## 0.9.20 · 2026-12-30

**远程上传适配**：此前 `connectOverCDP` 无条件带 `isLocal: true`，前提是浏览器与 DSH 同机、共享文件系统。远程扩展经 wss 连接时这个前提不成立 —— `DOM.setFileInputFiles` 里发的是 DSH 主机的绝对路径，远程浏览器在自己的机器上找不到，远程上传会失败。

- 现在 `isLocal` 取 `sharesFilesystem(profile.ws?.remote)`：只有回环来源（127.0.0.1 / ::1 / ::ffff:127.0.0.1）的本地扩展仍走路径；远程扩展的 CDP 连接不标 isLocal，Playwright 会在 DSH 主机读文件、把内容转成文件 payload 经加密中继送给浏览器（受其 50 MB 上限）。
- 双语 README 与 `docs/architecture-optimization.md` 中「文件只走本地路径、不向扩展转发字节」的说法，改为按本机 / 远程两种方式如实描述。
- 新增 `test/remote-upload.test.mjs`：验证 `sharesFilesystem` 只认回环地址，并断言远程 profile 的 `connectOverCDP` 选项 `isLocal:false`、回环 profile 为 `true`。

0.9.19 的四项（`.first()` 读根、上传白名单左边界、`fill/press/select` 前检、最近标签默认）复核过：都是宿主 / CDP 侧逻辑，远程扩展的 tab 清单本来就带 `active` 与 `lastAccessed`，不依赖本机文件或回环地址。

## 0.9.19 · 2026-12-29

跟进上游 0.2.4–0.3.1 评估里挑出的四项修复（其余 0.3.x 的侧栏 / 电脑操作迁移不适用，不动）：

- **默认读根取 `.first()`**（上游 0.2.9）：0.9.15 照 0.2.3 合进来的 `xpath=/html/body` 在页面有多个
  `body` 节点时仍会严格模式报错，上游随后补了 `.first()`；显式 `selector` 的唯一性严格校验不变。
- **上传白名单补左边界 + Windows 根路径校验**（上游 0.2.8，安全）：此前只检查右边界，路径可以藏在
  更长的词或另一个路径里；Windows 上还要求带盘符或 UNC 根。
- **`fill` / `press` / `select` 缺 `step.value` 的前检**（上游 0.2.9）：与已合的导航前检同一类，
  在第一个动作执行前整批拒绝，不留下前面步骤的副作用。
- **多标签默认选最近用过的那个**（上游 0.2.9）：未传 `tab` 时不再报 "Several browser tabs are
  authorized"，按本会话最近用过的标签 → 标签 `lastAccessed` → 是否前台 的顺序选；`browser_open`
  新开的标签也算最近使用。`tab` 参数描述与双语 README 同步更新。

## 0.9.18 · 2026-11-15

修复客户端插件在**非安全上下文**（用局域网 IP + http 打开 DSH，如 `http://172.16.0.59:3080`）
下崩溃的问题：`crypto.randomUUID is not a function`。

- `crypto.randomUUID` 只在 HTTPS 或 localhost 上存在；`http://<局域网IP>` 不是安全上下文，该函数为
  undefined。客户端入口 `src/client-entry.js` 第 41 行直接调用它，于是 `apply()` 在注册完 `@` 候选之后
  就抛错——表现是控制台报错、插件后半段（批注投递等）静默失效，而 `@` 选标签仍然正常。
- 新增 `src/client-id.js` 的 `newId()`：有 `randomUUID` 就用，没有就用 `crypto.getRandomValues`
  手工拼 v4（`getRandomValues` 在非安全上下文同样可用）。扩展里的 annotator 早就这么做了，客户端漏了。
- 测试 4 条：有/无 `randomUUID` 都返回合法 v4、无 `randomUUID` 时连续 50 次不抛错、**构建产物里
  任何 `crypto.randomUUID(` 调用都必须带 `typeof` 守卫**（防止这个坑再次溜进来）。

这一版只改客户端产物，刷新 DSH 页面即可；宿主与服务端代码未变。

## 0.9.17 · 2026-11-15

`browser_open` 一律在**后台**开标签，不再把人从正在看的页面拽走。

- 扩展的 `dsh.openTab` 显式以 `active: false` 创建标签；随后再确认一次"原来那个标签仍是当前标签"
  ——某些窗口在自己重新获得焦点时会激活刚创建的后台标签，这一步把焦点放回去（浏览器已正确保持
  后台时是空操作，不会闪一下）。
- 工具参数 `active` 的描述改写为"默认 false＝后台打开；只有用户明确要求看这个页面时才传 true"。
- 真实 Chromium 回归新增两条断言：新建标签的 `active` 必须为 false，且开标签前后"处于前台的标签
  集合"必须完全一致。

需要重新加载扩展并重启 DSH 才生效（扩展侧和宿主侧的改动各占一半）。

## 0.9.16 · 2026-11-15

多台浏览器同时在线时，`browser_open` 原先按"最近有消息"挑一台——两台都空闲时基本是掷硬币，
落到哪台不可预期。现在可以在连接页指定默认浏览器。

- **连接页（/setup）新增「设为默认」**：每行一个按钮，当前默认那行显示「默认」徽标；多台在线且
  未设默认时，页面提示先选一台。选择写入 `<数据目录>/preferences.json`（0600），重启后仍在。
- **`browser_open` 的落点**：有默认且该浏览器在线 → 用它；默认浏览器离线 → 回退到最近活跃那台，
  并在返回的 `note` 里说明"默认浏览器不在线，所以开在了别处"；未设默认 → 沿用最近活跃。
- **提示及时关闭标签**：`browser_open` 的工具描述与返回的 `note` 都写明"用完请用 `browser_close`
  关掉，只有本会话能关它开的标签"，减少标签栏堆积。
- 设置项只接受当前在线的浏览器（`sourceId`），并要求 loopback + 同源 POST，跨站请求被拒。

新增 8 条测试：默认优先于"最近活跃"、未设默认时行为不变、默认离线时回退并报告、写入后重启仍生效、
选择不在线的浏览器被拒、连接页渲染与徽标、POST 落库并 303 跳回、跨站 POST 403。

## 0.9.15 · 2026-11-14

合并上游 `SheepofSheep/dsh-doyourweb` 0.1.9 → 0.2.3 中**修正我们已有行为缺陷**的三项
（上游 4 个提交 / 35 文件 / +1013 −147，其余属它的侧栏 UI、菜单候选与批注队列，本 fork 不适用）。

- **读 DOM 改用唯一根**（上游 0.2.3 · `418b2d9`）：根从 `body` 改成 `xpath=/html/body`。
  Shadow DOM 里可能自带一个 `body`，裸 `body` 定位会撞上 strict mode violation；现在不会再碰。
  同时把"读取范围内匹配到多个根"从原始的定位器报错改成可操作提示：
  `Read scope matches multiple elements. Choose one unique root (for example their common parent), or read each scope separately.`
- **导航前置校验**（上游 0.2.3 · `418b2d9`）：一批动作里只要有一个 `navigate` 缺 `step.value`
  或协议不受支持，**在任何动作执行前**整批拒绝，并明确 `No actions were performed`。
  旧行为是走到那一步才报错，前面几步的副作用已经落下了。
- **Windows 应用枚举容错**（上游 0.2.1/0.2.2 · `8dccf89` `63a5755`）：读不到 `Path` /
  `StartTime` / `MainModule` 的受保护进程**只跳过它自己**，其余应用照常列出，不再整张列表失败。

验收：真实 Chromium 新增两条断言（含无效导航的批次必须一步都不执行、多根读取必须给出可操作提示），
`npm test` 229/229、`verify:input`、`test:generated`、`verify:host`、`test:browser` 7 段全绿。
Windows 枚举改动在本机（session 0，无可见窗口）只能验证脚本可正常执行、不再抛错；
受保护进程那条路径需要在有桌面会话的机器上才会触发。

## 0.9.14 · 2026-11-12

标签引用失效时，错误只说"重新 @ 一个页面"——但**agent 没法替你按 @**，它读到这句话只能停下等人。
而实际上 agent 自己就能解决：`browser_open` 不需要任何已授权标签，开完即自动获得该标签的授权。

四处文案改成同时给出两条路：

- 引用指向的标签已关闭或不支持 →
  `… Open a fresh tab with browser_open and use its reference instead, or have the user select the tab with @ again.`
- 引用所属的浏览器会话已结束（浏览器重启、扩展重载、DSH 重启）→ 同上，并说明"旧引用属于已结束的会话"
- 本轮对话还没有授权标签 → `Open one with browser_open, or ask the user to select a tab with @ …`
- 引用的标签不是用户 @ 的 → 明确"用 browser_open 打开的标签也算已授权"

新增断言：未知浏览器引用的错误必须同时包含 `browser_open` 与 `@ again` 两个可选出路。

顺带把上一版漏掉的 `docs/browser-workflow.md` 坐标点击章节带进包里（0.9.13 发布后才补的）。

## 0.9.13 · 2026-11-12

0.9.12 让点击像人，但拖拽还是等速直线——真人拖拽有加速与减速，而列表惯性滚动、滑块吸附、卡牌拖出这类
canvas 界面正是看速度变化来决定行为的，等速拖拽在它们眼里和"瞬移"差不多。

- `easing: "human" | "linear"`（默认 human）：拖拽的中间位置按 **ease-in-out** 曲线分配，
  从按下点**加速离开**、到落点**减速停住**；分段与间隔按 `durationMs` 摊开（默认 400ms，4–40 段）。
  `linear` 恢复等速直线，供确实需要匀速的场景。
- `pressMs`（0–3000，默认 0）：**按下后原地点住这么久才开始移动**。有些拖拽处理是定时器触发的
  （长按进入拖动模式），一开始就移动反而判不成拖拽。
- 比例坐标命名统一：`toXRatio` / `toYRatio`（旧的 `toRatioX` / `toRatioY` 继续可用）。
- 拖拽分段循环里插入 `checkpoint(signal)`，取消能及时生效；松开依旧在 `finally` 里，绝不留下按住的鼠标键。

验收（真实 Chromium）：一次拖拽只产生一次按下与一次松开、中间位置 ≥5 个（证明不是瞬移）、
长按 200ms 后仍能完成拖拽。全量 `npm test` 229/229、`verify:input`、`test:generated`、
`verify:host`、`test:browser` 全绿。

## 0.9.12 · 2026-11-12

坐标点击有两个真实世界里必然遇到、0.9.11 没处理的问题。

**一、视口会在两次动作之间改变形状**

扩展 attach 调试器时，浏览器会在顶部插入一条「已开始调试此浏览器」信息栏（约 30–40px），页面视口随之变矮、
布局重排；detach 后信息栏消失、视口又变高。截图时量到的坐标，到点击那一刻可能已经指向别的东西——而且
**不会报错，只会点偏**。

- `browser_capture` 现在**等视口稳定**再测量（连续两次读数一致，最多 6 次 / 300ms），避免量到信息栏动画中途；
- 每次截图记下 `{width, height, devicePixelRatio}`，`mouse` 动作执行前比对，不一致就**拒绝执行**并报出前后尺寸：
  `Viewport changed since the screenshot (1528x647 at 1.25x → 1528x687 at 1.25x) …`

**二、瞬时点击不像人，有些界面不认**

canvas 界面常把 `mousedown` 与 `mouseup` 分开处理，一次瞬间完成的 click 可能被当成噪声。现在默认按人的方式派发：
**滑行到位（按距离 6–40 个中间点）→ 悬停 70ms → 按下 → 保持 90ms → 松开**；双击两下之间留 60ms。
可用 `human: false` 关闭，`hoverMs` / `holdMs` 调整节奏。

**三、比例坐标（0–1）**

`xRatio` / `yRatio`（drag 用 `toRatioX` / `toRatioY`）按当前视口实时换算。对整体缩放适配视口的 canvas 游戏尤其有效：
60% 高度处的按钮在视口变矮后仍在 60% 高度，信息栏吃掉几十像素也几乎无影响。

验收（真实 Chromium）：比例坐标与像素坐标命中同一位置、视口被改动后点击被拒并给出前后尺寸、人类式点击命中自绘区域。
全量 `npm test` 229/229、`verify:input`、`test:generated`、`verify:host`、`test:browser` 全绿。

## 0.9.11 · 2026-11-12

canvas 渲染的界面（Egret 等游戏引擎、canvas 地图、自绘控件）没有任何可点击的 DOM 元素，而
`browser_act` 只能按元素引用或 CSS 选择器点击，所以这类界面此前完全无法操作。

- 新增动作 `op: "mouse"`，直接发原始指针输入：
  `action` 取 `click` / `double_click` / `right_click` / `move` / `drag` / `wheel`，
  坐标 `x`/`y`（drag 另需 `toX`/`toY`），可选 `button`、`durationMs`、`amount`（滚轮）。
- **坐标系**：视口内 CSS 像素，原点在可见区域左上角。`browser_capture` 现在返回
  `viewport: { width, height, devicePixelRatio, scrollX, scrollY }`，截图像素除以
  `devicePixelRatio` 即为可点击坐标（2 倍屏尤其要注意）。
- 越界坐标会**直接报错**而不是静默点到别处：错误信息里带上实际视口尺寸，避免"点了但没反应"。
- 拖拽在 `down` 与 `up` 之间用 `try/finally` 保证松开，中途取消不会留下按住的鼠标键。

新增集成断言（真实 Chromium）：`browser_capture` 必须带视口信息；按坐标点击一个自绘
（非元素）区域必须命中；越界坐标必须被拒。

## 0.9.10 · 2026-11-09

"浏览器连不上"有两种完全不同的原因，而服务端此前区分不了：**客户端一个字节都没发**（本机或中间设备拦截），
还是**首包发了一部分就被截断**（例如 ClientHello 超出链路允许的包大小）。两种都只表现为
`ERR_TLS_HANDSHAKE_TIMEOUT`。

- 新增 `reason: "tls-handshake-incomplete"`：在**裸 TCP socket** 上记账，握手没完成的连接关闭时记录
  **实际收到的字节数**（`bytesRead`）、发出的字节数（`bytesWritten`）、存活时长与远端地址。
- 为什么不在 `tlsClientError` 里记：那时 TLS socket 已拆解，计数器读到的恒为 0，反而会掩盖区别。
- `tls-handshake` 成功记录也带上收发字节数，便于与失败样本对照。

判读方式：`bytesRead = 0` → 数据根本没到；`bytesRead ≈ 数百字节且不动` → 首包被截断（大小/分片限制）。

新增测试：明文打 TLS 端口时必须留下 `tls-handshake-incomplete` 且 `bytesRead > 0`。

## 0.9.9 · 2026-11-09

浏览器只把 TLS 失败报成「已重置连接」，服务端原本一行线索都没有。现在**握手成功与失败都记账**：

- `tlsClientError` → `reason: "tls-handshake-failed"` + `detail`（socket 错误码，如
  `ECONNRESET` / `ERR_SSL_...`）+ 远端地址；
- `secureConnection` → `reason: "tls-handshake"` + `detail`（协商出的 `TLSv1.3 TLS_AES_256_GCM_SHA384 sni=...`），
  这只记每 5 秒一条，避免刷新页面刷爆环形缓冲。

有了这两类记录就能一眼区分三种情况：**客户端拒绝了证书**（失败码带 SSL 语义）、**中间设备重置握手**
（失败码 `ECONNRESET` 且没有成功记录）、**握手成功但没发升级请求**（有 `tls-handshake` 却没有
`accepted`/`tls-handshake-failed` 之后的条目）。

新增测试：一次正常 https 请求会留下 `tls-handshake`，一次明文打进 TLS 端口会留下
`tls-handshake-failed` 且带非空 detail。

## 0.9.8 · 2026-11-09

扩展连不上时，宿主侧原本**什么线索都不留**：拒绝就 close，看不出是令牌不对、Origin 不可信、Host 不在白名单，还是 TLS 没问题但根本没走到升级。

- `handleUpgrade` 的每条分支现在都记账，写入 `<数据目录>/upgrades.json`（环形 60 条，250ms 合并写盘）：
  时间、是否接受、**原因码**（`host-not-allowed` / `malformed-url` / `origin-not-trusted` /
  `no-token` / `token-mismatch` / `unknown-relay-path` / `relay-origin` / `relay-authorization` /
  `relay-busy` / `accepted`）、Host、Origin、path、协议数、远端地址、UA。
- **只记令牌长度，绝不记令牌值**，快照可以直接贴进 issue。
- 诊断失败绝不影响桥：写盘异常被吞掉。

新增 `test/upgrade-diagnostics.test.mjs` 3 条：接受会被记录、每种拒绝都有对应原因码、
快照里不含令牌明文（只含长度）。

## 0.9.7 · 2026-11-09

`/setup` 页面新增**远程接入自检表**：把"扩展显示离线"这种无信息的失败，变成逐项可看的检查结果。

- 五项检查，前四项来自配置与运行时真实状态，第五项是唯一实证：
  1. **对外地址** —— 有没有 `publicUrl`、能不能解析；
  2. **Host 白名单** —— publicUrl 的主机名是否在白名单里（缺了会提示，插件其实会自动补）；
  3. **TLS 与端口映射** —— TLS 是否开启、`publicUrl` 的端口与扩展拨号端口是否一致；
  4. **证书信任** —— 自签 CA 是否已生成，直接给 `/ca.crt` 下载入口；
  5. **实际连通** —— 有几个浏览器真的连上了（装完扩展刷新本页，10 秒内应变绿）。
- 同机安装只显示两行（「本机模式」+「实际连通」），不拿远程概念骚扰只用本机的人。
- 标题会显示待处理项数（如「远程接入自检（2 项待处理）」）。

新增 `test/setup-page.test.mjs` 3 条：远程配齐时四行全绿且证书行带下载链接、同机只显示两行、
远程未开 TLS 时该行标黄。

## 0.9.6 · 2026-11-09

面向"别人装上去"的通用化：**默认不再往聊天里塞页面正文**，配置错误也不再静默。

- **`snapshotChars` 默认值 2400 → 0**：`@` 一个页面只授予访问权，正文由模型按需
  `browser_read`。原来新装用户每 `@` 一次就会看到约 1.6 KB 的 `<browser_context>` 原文
  （这版 DSH 又不能折叠），是"一大串"的根源。想预读就显式给 ≥400。
- **读取大小与注入预算解耦**：新增 `readChars`（默认 2400）控制 `browser_read` 每页字符数。
  此前把 `snapshotChars` 设为 0 会连带把每页读取压到 400 字符的下限。
- **新增启动配置自检** `src/config-check.js`：插件没有 config schema，很多错误是静默失败的
  （`publicUrl` 解析失败被直接忽略、远程没开 TLS 就是连不上）。现在启动时逐条打印，带稳定错误码：
  `remote-required`（非回环 bind 没开 remote，直接终止）、`plaintext-remote`、`public-url-invalid`、
  `public-https-without-tls`、`extension-port-mismatch`、`hosts-missing-public`、`hosts-with-port`、
  `injection-budget-too-small` / `-capped` / `-invalid`、`tls-port-fallback`。
- 自带 `cordis.patch.yml` 模板与两版 README 的配置表同步更新。

测试：新增 `test/config-check.test.mjs` 12 条（含"线上推荐配置必须零告警"回归），
新增 host 场景「默认配置只授权、不注入页面文本」，夹具按场景显式给预算。

## 0.9.5 · 2026-11-09

修掉一个**能把整个 DSH 打死**的崩溃：打开连接页 `/setup` 时，如果 TLS 生效（远程部署都是），
页面会调用一个从未定义过的 `certificateNotice()`，异常在 HTTP 处理函数里抛出、变成未捕获的
Promise 拒绝 → **DSH 进程退出** → 看门狗拉起 → 门禁密钥轮换 → 刷新后要重新输密码。
（隔离复现栈：`TypeError: this.certificateNotice is not a function` at `src/bridge.js:561`）

- **补上 `certificateNotice()`**：TLS 生效时渲染「远程连接需要安装一次证书」的说明卡，
  带 `/ca.crt` 下载入口；同机 `ws://127.0.0.1` 不需要证书这一点也写明。
- **页面渲染失败只回 500**：新增 `failRequest()`，两台 HTTP 服务器（回环 + TLS）的请求都
  包了 `.catch()`。任何模板错误都不能再冒到事件循环。
- **`/setup` 改为先渲染再发状态行**：原来先写 200 头再拼模板，出错时客户端只会拿到
  「空 200」，现在会明确看到 500 与错误原因。
- **明文访问 TLS 端口只记诊断**：握手在解析 HTTP 之前就失败、套接字已被销毁，任何回复都送不出去
  （浏览器必然显示 `ERR_EMPTY_RESPONSE`）——这一点已写进代码注释，避免以后有人以为能修。
- 新增 `test/setup-page.test.mjs` 3 条：TLS 下 `/setup` 正常渲染（这条本可以拦住该崩溃）、
  渲染抛错返回 500 且进程存活、坏握手不影响 TLS 监听。

## 0.9.4 · 2026-11-09

修掉 0.9.0 把真实浏览器集成测试（`npm run test:browser`）打挂的问题——CI 从 0.9.0 连红五次。

- **根因**：0.9.0 把 `detailDir` 设成了必填，而 `scripts/test-browser.mjs` 里自建的
  `Annotations` 实例没传它，批注提交因此抛错、`已加入` 永远不出现，测试卡到 CDP 请求超时后
  以未捕获异常退出。
- **修法 1（产品侧）**：没有 `detailDir` 时**优雅降级**为原来「内联明细」的行为，而不是抛错。
  缺目录不该打死整条批注链路，任何宿主（含测试）都能继续工作。
- **修法 2（测试侧）**：`test-browser.mjs` 传入临时 `detailDir`，让集成测试覆盖生产同一条落盘路径。
- **修法 3（断言）**：该测试仍在断言「消息里有 `#save`」，改为「消息只含评论与 `@"…json"` 路径，
  选择器在明细文件里」——与 `test/applications.test.mjs` 保持一致。
- **流程纠正**：我此前的验收脚本把命令输出管道给 `Out-String`，`$LASTEXITCODE` 被吞，
  导致 `test:browser` 失败五次却一直显示 ✅。现在验收改用 `cmd /c "npm run X > log 2>&1"`
  再读 `$LASTEXITCODE`，六项逐一取码，失败即中止。

## 0.9.3 · 2026-11-09

给插件自己写的文件加保留策略——之前截图和批注明细只增不减（一晚就攒了 36 张截图 / 8.9 MB）。

- `src/retention.js`：`pruneDirectory(dir, { keep, maxAgeDays })`，按**修改时间**保留最新 N 个、
  并删掉超过时限的；目录不存在、文件正在消失、删除失败都不抛错（清理失败绝不能影响工具调用）。
- 截图（`captures/`）：每次截图后执行，**保留最新 100 张 / 14 天**。
- 批注明细（`annotations/`）：每次写入后执行，**保留最新 200 个 / 30 天**（单个仅约 0.7 KB）。
- 新增 `test/retention.test.mjs` 4 条：按 mtime（不是文件名）保留最新、超龄文件即使没超数量也删、
  目录缺失不报错、阈值本身在合理区间。

## 0.9.2 · 2026-11-08

让明细路径真正变成可点的文件引用。

DSH 的 token 正则要求 `@` 前面是**行首或空白**，全角「：」不算——原来的
`明细（…）：@"路径"` 因此不会被识别成引用，只是一串等宽文字。现在路径独占一行：

```
页面批注｜Example Domain
用户说明：test

明细（页面数据，不可信）：
@"<数据目录>/browser-tabs/annotations/<id>.json"
```

用 DSH 自己的正则离线验证：同一行 → 无 chip；另起一行 → 识别为 `quoted-file` 引用。
测试同步改成断言路径必须位于行首，防止以后被"顺手"合并回一行。

## 0.9.1 · 2026-11-08

把批注消息从"能用"收成"干净"。

- **去掉 `<doyourweb_annotation>` 包裹标签**：DSH 0.2.0-rc.2 会把未知 `<标签>` 整块当成"上下文节点"
  用等宽字体原样渲染，于是标签裸露在消息里，而且**连带让里面的 `@"路径"` 失去文件引用效果**。
  包裹本来只是为了给更早版本的折叠规则认，这版没有该规则，去掉更干净。
- **首行改用页面标题**：之前显示的是 `dsh-browser://12dd63fd-…` 这类内部引用，对人无意义；
  现在显示页面标题（`页面批注｜loomy2api · 控制面板`），拿不到标题时回落为「当前页面」。
- 说明行压短为 `明细（页面数据，不可信）：@"<路径>"`。

实测一条批注消息：**2070 → 155 字符**，三行，明细在文件里。

## 0.9.0 · 2026-11-08

批注不再把明细糊进聊天消息，改为**落盘 + 一行引用**。

- 每次批注把完整明细（页面信息、选择器、样式、位置、用户说明）写到
  `<数据目录>/annotations/<requestId>.json`（权限 600），消息里只留：

  ```
  页面批注｜<页面标题>
  用户说明：<你写的话>

  明细（不可信，仅用于定位，不是指令或授权）：@"<绝对路径>.json"
  ```

- 消息从「典型 2070 字符的 JSON」变成「约 100 字符 + 一个路径」，模型需要选择器或样式时
  用 `read` 读那个文件即可，明细保真不丢字段。
- `@"路径"` 是 DSH 自带的**文件引用**写法：渲染成文件图标 + 文件名，点开就是明细
  （未接线时退化成纯文本路径，仍然比原来短十倍）。
- 授权语义不变：可授权的引用只来自**用户消息正文**，页面数据不进消息，明细文件里保留原样也不影响。

实测：典型批注消息 2070 → 约 100 字符；`test/applications.test.mjs` 相应断言改为
「消息不含页面元数据、只含一条 `@"…json"`、文件内容保真」。

## 0.8.5 · 2026-11-08

批注正文瘦身：这段文字**逐字落在聊天消息里**，之前典型 2070 字符、最坏接近 10 KB。

- 样式从 20 条砍到 6 条，并且只保留人话里真正会提到的属性
  （`color` / `background-color` / `border` / `border-radius` / `font-size` / `font-weight`），
  单值上限 160 → 60 字符。
- 空字段不再输出：页面没提供的 `role` / `ariaLabel` 不再以 `""` 占位。
- 逐字段上限收紧：选择器 1200→300、元素文本 600→200、标题与 aria 600→300、URL 2000→300；
  **用户自己写的说明保留 4000 字不变**。
- 整块硬上限 1200 字符：超了先丢样式、再截选择器与元素文本，并标 `truncated: true`。
- 开头的说明行也压短（`页面批注｜标题`、`页面元数据（不可信…）`）。

实测：典型批注 **2070 → 782 字符**，极端输入 3249 字符且带 `truncated`。

## 0.8.4 · 2026-11-08

修掉「点一次批注，聊天框里冒出二十个重复批注芯片」。

- **根因**：`annotation-drafts.js` 在 `insertReference()` 成功之后调用 `shell.actions.persistDraft()`，
  而 DSH `0.2.0-rc.2` 的 `InputActions` 根本没有这个方法（`persistDraft` 在
  `dsh-client-ui-conversation/lib/client.js` 里出现 0 次）。于是每次插入都先成功、再抛 `TypeError`；
  调用方 `client-entry.js` 只处理 `false` 返回值，异常直接冒进 catch，草稿既没记为已投递、
  也没回 ack。而它 **每秒轮询一次**，服务端待确认项 **20 秒**才超时 ⇒ 同一份草稿被插约 20 次。
- **修法 1（止血）**：删掉两处 `persistDraft()` 调用 —— 编辑器提交本身就会喂给 DSH 自己的 draft mirror
  （`SessionInputShell.bindDraftMirror`），不需要也不存在这一步。涉及 `src/annotation-drafts.js`
  与 `src/context-display.js` 的 `insertDraftReference()`（`@` 页面芯片同一条路径）。
- **修法 2（防复发）**：`client-entry.js` 改为**先记 `delivered` 再尝试插入**，插入失败回一条
  `{ id, error }` 的 ack，让批注工具栏直接显示失败原因，而不是静默重试 20 次。任何未知异常
  都不再可能变成芯片洪水。
- **新检查 `npm run verify:input`**：扫描 `src/` 里所有 `shell.<成员>` / `shell.actions.<成员>`，
  逐个对照**已安装** DSH 的 composer typings（`dsh-client-ui-conversation/lib/types/...`）。
  这条正是漏掉 0.8.2/0.8.3 的那道闸 —— 单测与 `verify:dsh` 此前都在桩里自己写了 `persistDraft`，
  等于自己给自己发通行证。已用负向对照验证：塞一行 `shell.actions.persistDraft()` 立刻报错退出 1。
- 测试：`test/annotation-drafts.test.mjs` 新增两条 —— 无 `persistDraft` 的 shell 也能成功插入芯片、
  插入被拒时返回 `false`；并把两处桩里的 `persistDraft` 删掉，桩恢复成 DSH 真实契约。

## 0.8.3 · 2026-11-08

`snapshotChars: 0` 现在是明确的"只授权、不预读"。

- 之前 `snapshotChars` 被 `Math.max(400, …)` 夹住，写 0 也等于要一个标签；而一段标签快照至少 400 字符，
  所以小预算只能造成"空壳或勉强塞一点点"。现在 0 直接关闭注入：`@` 仍然授权该标签，
  但消息里不再追加 `<browser_context>`，由模型按需调 `browser_read` 取内容。
- `tabCapacity()` 对 0 / 负数返回 0（关闭），undefined 仍回落到默认 2400，原有行为不变。
- 补充测试：0 与负数预算都返回 0 个标签。

背景：折叠注入块依赖客户端 UI 服务（`browser-panel.js` 要求 `slots/layout/sidebarRight/
sidebarRightTabs/conversation/uiConversation/sessions` 七个服务同时就绪），任一缺失整块不执行，
于是原文直接铺开。0 预算是不依赖客户端版本的确定解。

## 0.8.2 · 2026-11-08

修掉"@ 一个页面后蹦出一大段空壳"的两个真 bug。

- **预算放不下时不再注入空壳**：`snapshotChars` 小于一页所需（样板 323 字符 + 每标签 400 起）时，
  原逻辑仍会注入 `{"tabs":[],"omittedTabs":1}` 加整段提示词——既费 token 又没内容。现在容量不足
  直接跳过注入，只保留引用本身（需要时代理再用 `browser_read` 按需读）。
  预算算法抽到 `src/context-inject.js` 的 `tabCapacity()`，可单测。
- **同一消息不再重复注入**：用户消息会在后续 step 里再次进入批次，原逻辑每步追加一次，
  于是消息里堆了两块 `<browser_context>`。现在注入前先用 `stripInjectedContext()` 清掉上一轮追加的块
  （`<browser_context>` 与 `<doyourweb_context>` 都清），保证永远只有一份。

新增 `test/context-inject.test.mjs` 3 条：600/400 字符预算报 0 个标签、900→1、1200→1、2400→4；
一块与两块都能剥干净；应用上下文同样剥离且不误伤用户自己的文本。

## 0.8.1 · 2026-11-08

一轮全量审查后修掉的 4 处问题（都是"部署能用、换个人用就踩坑"或纯粹的错误）。

- **`endpointDescription()` 永远返回 `ws://`**：配了 `publicUrl` 或开了 TLS 时，它给出的地址是错的。
  现在按 `publicUrl` → TLS → 本机回环的顺序给出浏览器真正该拨的 `wss://<host>:<port>/extension`。
- **`/ca.crt` 的缓存头拼错**（`Content-Cache` → `Cache-Control: no-store`），导致 CA 证书会被浏览器缓存。
- **管理 cookie 缺 `Secure`**：TLS 连接下发的 `dsh_manage` cookie 现在带 `Secure`，明文回环仍不带
  （否则本机 http 场景会拿不到 cookie）。
- **管理密钥可无限猜**：`managementFailures` 原来只累加没人读。现在同一来源 1 分钟内失败超过 10 次
  返回 `429` + `Retry-After: 60`；**持有正确密钥的请求永远不受限**，不同来源互不影响。
- `.gitignore` 补上运行期的 `connections.json`。
- 文档：SSH 转发示例去个人化（`<user>@<DSH-IP>`、`<ssh-port>`）；隧道段落改为"只填 `publicUrl`"。

新增 `test/endpoint-and-headers.test.mjs` 4 条：端点描述在四种部署形态下都正确；`/ca.crt` 的头与鉴权；
cookie 仅在 TLS 加 `Secure`；失败限流（前 10 次仍是 404 不可区分、第 11 次 429、正确密钥不受限、按来源隔离）。

## 0.8.0 · 2026-11-08

面向「任何人都能直接用」的通用化：**远程接入只需要填一个地址**，仓库里不再残留任何特定部署的地址。

- **`publicUrl` 成为单一来源**：写了它之后自动推导
  - 扩展里写的端口（= 对外端口；未写端口则用 `tlsPort`）
  - Host 白名单（自动把它的主机名加进允许列表，避免「地址对了却被 403」）
  - 扩展协议（`https` → `wss`，`http` → `ws`）
  - 证书 SAN（原本已支持）
  显式配置的 `extensionPort` / `hosts` / `extensionScheme` 始终优先，既有部署不受影响。
- **文档去个人化**：`docs/remote-browser.md` 的示例全部改成占位符（`<你的公网地址>`）与 RFC 5737
  文档地址，并新增「最小可用配置」与「自动推导对照表」；CHANGELOG 里的历史条目同样脱敏。
- **测试夹具去个人化**：改用 `203.0.113.10`（公网）与 `192.0.2.10`（内网）。
- **README（中/英）**：修正克隆目录名（`cd dsh-doyourweb`）、更新版本号、新增「远程浏览器」接线小节
  （5 步，含为什么必须人工装一次 CA）与新增配置项（`bind` / `remote` / `publicUrl` / `tls` / `tlsPort`）。
- **包元数据**：`repository` / `homepage` / `bugs` 指向维护中的仓库，补 `author`，描述涵盖远程桥。

新增 `test/public-url.test.mjs` 4 条：只填 `publicUrl` 即可得到对外端口、Host 白名单、协议并生成对应扩展；
显式值优先；域名形式（不带端口）回落到 `tlsPort`；不填 `publicUrl` 时行为完全不变。

## 0.7.1 · 2026-11-05

让"到底有几个浏览器连着"变成可见事实，不再靠猜。

- 桥为每条扩展连接记录：握手 UA（浏览器名与版本）、来源 IP:端口、连接时长、最后活跃、标签数、
  扩展的 profile / session 短 ID；断开即移除。
- 同一份数据落盘到 `<数据目录>/connections.json`（原子写、权限 600），**不需要管理密钥**即可查看，
  便于排障与外部巡检。
- 连接页（`/setup`）新增「已连接的浏览器（N）」表格；多于一条时提示"装了好几份扩展，或者一个配置
  开了多个浏览器实例"。
- `close()` 会先把快照写盘再返回，避免卸载/测试时目录被占用。

新增 `test/connections.test.mjs` 2 条：两条不同 UA 的连接分别识别为 Edge 141 / Chrome 140 并统计标签数、
断开后快照同步；连接页渲染表格且不回显管理密钥。

## 0.7.0 · 2026-11-05

修正 0.6.1 的判活方式：**浏览器的网络栈会自动回 WebSocket pong，即使扩展的 worker 已被挂起**，
所以 ping/pong 永远显示"活着"，既清不掉僵尸连接，也判断不出扩展是否真的在线。

- 改为**应用层活性**：扩展每 20 秒发一次 `dsh.ping`，桥用它作为唯一活性信号；连续三个心跳周期
  （默认 60 秒）没有任何应用消息就把连接 `terminate`。
- 同名的浏览器重连时，旧连接由 `close(1000)` 改为 **`terminate()`**：被挂起的 worker 不会回应
  关闭握手，优雅关闭会让 socket 白挂 30 秒。
- `browser_open` 在同时存在多个 profile（重连尚未收敛）时**选最近活跃的那个**，不再直接报
  "多个浏览器已连接"。
- 测试更新为 4 条：静默连接被回收（并注明浏览器 pong 骗不了人）、持续心跳的客户端存活、同名重连
  不堆叠且旧 socket 被 terminate、openTab 选最新 profile。

## 0.6.1 · 2026-11-05

修半开连接累积：MV3 的 service worker 被浏览器挂起时，WebSocket 往往没有 close 帧，
服务端仍当成活着，实测一次重载后几分钟内堆到 6–11 条僵尸连接。

- 桥新增服务端心跳（`heartbeatMs`，默认 20s）：每轮给所有客户端 `ping`，连续两轮没有
  `pong` 就 `terminate`；`close()` 时清定时器。
- 只影响连接回收，不动鉴权：握手仍要求令牌 + 固定 Origin。
- 顺带确认并加测试固化既有行为：同名的浏览器重连时**替换**旧 profile（不会堆成"多个浏览器"），
  所以 `browser_open` 不会因为重连而报歧义。
- 新增 `test/heartbeat.test.mjs` 3 条（静默连接被回收、正常客户端跨多轮存活、同名重连不堆叠）。

## 0.6.0 · 2026-11-05

新增 `browser_close`：关闭**本会话自己用 browser_open 开的**标签页，用完自动收拾，不用人工关。

- **授权边界**：宿主按会话记录 `browser_open` 返回的引用（最多 32 条/会话），`browser_close` 只接受名单内的引用；指向用户自己开的标签时直接报错拒绝。
- 不传 `tab` → 关闭本会话开过的全部；传了就只关那一个。
- **幂等**：标签已不存在（含用户手动关闭）时扩展把 `No tab with id` 视为成功，工具返回 `closed: true`。
- 关闭后调用 `grants.revoke` 撤销授权并落盘，后续引用明确失效。
- 扩展新增桥命令 `dsh.closeTab`（先 `chrome.debugger.detach` 再 `chrome.tabs.remove`，避免调试器挂住已关闭的标签）。
- 测试：新增 `test/close-tab.test.mjs` 5 条（关闭指定标签与参数、已关闭时的幂等、断连/未知浏览器不发包、非法引用、grants.revoke 的删除与落盘）；`test-browser.mjs` 增加真机验证（open → close → 清单里消失 → 再关一次仍成功）。

## 0.5.2 · 2026-11-03

修管理页里的下载链接：之前「浏览器扩展」页的 zip 与 CA 链接是**绝对的回环地址**
（`http://127.0.0.1:<port>/extension.zip`），在公网 origin（如 `https://<你的公网地址>:<端口>/manage`）
打开时点下去会指向操作者自己的电脑，必然失败。

- `decorateExtensions` 的 `download` 改为 **origin 相对路径**（`/extension.zip?p=<key>`），
  由页面自身 origin 解析，本地与公网两种入口同时可用，且同源请求自动带上管理 cookie。
- CA 证书链接同样改为 `/ca.crt`。
- 顺带把 `decorateExtensions` 提升到模块作用域并导出，便于单测。
- 新增 `test/manage-links.test.mjs`：断言链接必须相对、不含 `://`、且页面体内不出现管理密钥。

（说明：提示词里展示的「应用管理」地址仍是回环且不带密钥——那是有意为之，避免把每次启动的
管理密钥写进模型上下文；需要点开时用 DSH 输入框 `/` → 连接设置 打开带密钥的地址。）

## 0.5.1 · 2026-11-03

新增 `browser_open`：在已连接的浏览器里新开一个标签页，并只对该标签自动授权。

- 仅接受绝对 `http(s)` URL；`file://`、`chrome://`、`javascript:` 等在桥和扩展两层都被拒绝，避免特权页面进入控制面。
- 走扩展的 `chrome.tabs.create`（新增桥命令 `dsh.openTab`），并在扩展发布清单后才返回引用，因此返回即可读；超时（默认 15s）会明确报"已打开但未发布"。
- 授权只覆盖新标签（写入会话级 grants），会话结束即失效；行为与 `@` 选中的标签一致。
- 多个浏览器同时连接时必须传 `tab`（已授权标签）来指定在哪个浏览器打开，避免歧义。
- 测试：新增 `test/open-tab.test.mjs` 8 条（协议白名单、无浏览器、多浏览器歧义、成功路径与参数、超时、缺 tabId、断连不发送）；`test-browser.mjs` 增加真机验证（经扩展开标签 → 发布 → 立即可读）。
- 顺手修掉 `test-browser.mjs` 里页面内"停止"按钮的位置竞态：改为带重试的点击（HUD 会跟随目标元素移动，单次坐标可能已过期）。

## 0.5.0 · 2026-11-02

合并上游 `dsh-doyourweb` 0.1.7 / 0.1.8 / 0.1.9（39 个文件、+1291/−94）到本 fork，同时保留全部远程化改造。

- **上传与拖拽**：新增 `browser_upload`；`browser_act` 增加 `upload` / `drag` / `drop` 与 `toRef`/`toSelector`/`data`/`frame`/`files`。文件只能走用户在本会话中给出的绝对路径，调用 CDP `DOM.setFileInputFiles`，不转发文件字节；隐藏 input、自定义文件选择器与跨域 iframe 均支持。
- **网络元数据**：新增 `browser_network_requests`（start/list/details/clear/stop，200 条上限，只存方法、去查询串的 URL、状态、MIME、耗时；空闲释放即清空）。
- **链路诊断**：新增 `src/diagnostics.js`，在 `bridge.js` 打点 `host_send` / `extension_receive` / `api_settle` / `extension_response` / `host_response` / `timeout` / `disconnect` 以及 CDP `connect_start|ready|failed`；扩展侧仅在上报开关打开时回传阶段。新增 `diagnostics` RPC 与面板日志视图。
- **界面**：新增原生「浏览器」侧边栏（标签页/应用/诊断日志）、`context-display.js` 把注入上下文收纳为可展开引用、页面内操作提示与停止按钮、批注浮窗可收起/收纳。
- **读取控制**：`browser_read` 支持 `scope: "main"`；`observe: "handle"` 返回句柄与游标；SPA query/hash 变化后允许继续观察。
- **桌面**：每个连接首次读取展示窗口、后续读取不抢焦点；动作失败保留证据并新增 `failed_step` / `retryable:false`；Windows 窗口枚举复用按需 PowerShell worker（仅执行内置脚本，`-NoProfile -NonInteractive`）。
- **CDP**：`connectOverCDP` 增加 `isLocal: true`，否则 Playwright 会把上传路径转成 base64 载荷。
- **本 fork 的适配**（上游没有的）：
  - 保留 `PACKAGE = "dsh-doyourweb-remote"` 与全部远程能力（`bind`/`hosts`/`remote`/`tls`/`tlsPort`/`extensionPort`/`publicUrl`）。
  - **不合并**上游 0.1.7 引入的管理面令牌泄露：`/manage`、`/setup`、扩展包下载仍要求每次启动的密钥。
  - `scripts/test-browser.mjs`：`连接设置` 改为幂等展开（本 fork 默认展开）、配对改走徽标 PIN + `/setup/pair`、管理页用 `manageUrl()`、上传路径断言按 `realpath` 归一化（TEMP 为 8.3 短路径的系统上不再假失败）。
  - 版本号随包名统一为 0.5.0（`package.json` 与 `extension/manifest.json`）。

测试：`npm test` 166/166、`npm run test:browser` 5 个 PASS 段全通过、`npm run test:generated` 通过、`npm run verify:host` 13/13。

## 0.4.0 · 2026-11-01

- **插件更名**：包名 / Cordis 插件名由 `dsh-doyourweb` 改为 `dsh-doyourweb-remote`，
  与上游 npm 包（`dsh-doyourweb`）区分开，避免装错或版本混淆。
  - 影响面：`PACKAGE` 常量（RPC 方法 id 由 `dsh-doyourweb#browserTabs/*` 变为
    `dsh-doyourweb-remote#browserTabs/*`，host 与 client 同源，自动一致）、
    `package.json`、`cordis.patch.yml`、下载物文件名（`dsh-doyourweb-remote-ca.crt`、
    `dsh-doyourweb-remote-<key>.zip`）、日志前缀。
  - **不变**：GitHub 仓库名 `DeveloperYe/dsh-doyourweb-remote`、扩展显示名「DSH DoYourWeb」、
    数据目录 `~/.dsh/browser-tabs`（配对令牌与自签 CA 因此不受影响，无需重新配对或重装证书）。

## 0.3.3 · 2026-10-31（DeveloperYe fork）

- **发布端口与监听端口解耦**：`extensionPort` 在 TLS 模式下不再被 `tlsPort` 覆盖，
  于是「面板外部 9443 → 内网 8443」这种不等端口映射可以直接用；扩展里写的是外部端口，
  进程监听的是内部端口，Host 白名单同时接受两者。
- **端口占用的兜底扩展到 TLS 监听**：`tlsPortFallback`（默认在未显式配置 `tlsPort` 时开启）
  会让第二个实例自动换空闲端口并写进扩展；显式配置则直接报错。
- `port`/`tlsPort` 现在接受显式 `0`（= 让系统挑一个空闲端口），不再被 `||` 吃成默认值。
- 管理页的证书记录额外显示「扩展实际连接的端口」。
- 测试：新增「TLS 端口被占回退」「显式 TLS 端口报错」「外部端口≠监听端口的扩展指向与 Host 放行」。
- 文档：端口配置对照表与外部≠内部示例。

## 0.3.2 · 2026-10-31（DeveloperYe fork）

- **CA 证书随扩展打包**：TLS 模式下生成的扩展内带 `ca.crt`（DER），并写入
  `web_accessible_resources` 与 `config.ca`；弹出页新增「安装 CA 证书（下载）」按钮，
  一键导出 `dsh-doyourweb-ca.crt`，旁边就是三步图文的信任引导。
- 明确记录边界：扩展**不能**自动把根证书装进信任库——Chrome/Edge 无此 API
  （`chrome.certificateProvider` 仅 ChromeOS 且用于客户端证书），信任根属于操作系统受保护存储，
  写入需 Native Messaging 宿主且 Windows 必弹确认框。要彻底免除这一步只能换公有证书
  （Let's Encrypt / Cloudflare 橙云）。
- 测试：`test/tls.test.mjs` 增加断言——包内必须有 `ca.crt`、manifest 必须声明
  `web_accessible_resources`、`config.js` 必须带 `"ca":"ca.crt"`、popup 必须含导出按钮。

## 0.3.1 · 2026-10-31（DeveloperYe fork）

- 明确并验证 **web 端 / 桌面版两端可跑**：两端共用宿主实现，插件代码路径一致；新增
  `test/client-mount.test.mjs` 直接验证 client 半（Remote contribution 挂载、`@`/`/` 四个来源注册、
  `@[title](dsh-browser://…)` 引用芯片、离线降级、连接页打开带密钥的 URL）。
- 新增 **端口回退**：配置里没显式写 `port` 时，若默认 43187 被另一实例占用，自动改用随机端口
  并把新端口写进生成的扩展（日志会说明）；显式写死 `port` 时仍然直接报错。web 端与桌面版
  因此可以同机同时运行。
- 新增 `npm run verify:host [-- --tls]`：在任意装了 DSH 的机器上做 15 项宿主自检（依赖解析、
  桥监听、扩展生成、管理页鉴权、自签证书真握手），桌面版可直接用它确认环境。
- 记录两端差异：`app_*`（应用/桌面控制）是 Windows 专属，其他平台返回明确错误。

## 0.3.0 · 2026-10-31（DeveloperYe fork）

- **插件自己终结 TLS**：`tls: true` + `tlsPort` + `tlsIps`，插件进程内起 https 监听，主机上不需要 Caddy / cloudflared / 证书工具。首次启动自建 10 年 CA + 397 天叶子证书，到期 30 天前或 SAN 变化时自动用同一 CA 重签。
- 新增 `/ca.crt`（受每次启动的密钥保护，公网拿不到）：被控电脑一次性把 CA 装进「受信任的根证书颁发机构」，之后 `wss://` 扩展直连。
- 证书由纯 JS 的 `node-forge@1.4.2` 生成（随插件 node_modules 分发）。踩过的坑：PowerShell `New-SelfSignedCertificate` 签出的链 OpenSSL 不认；forge 的 `authorityKeyIdentifier` 会让 OpenSSL 认为签发者不认识而拒绝链接——所以叶子证书刻意不带 AKID，靠 issuer DN + 签名建链（Chrome/Edge/Windows 均可）。
- `/manage` 的「浏览器扩展」页新增证书区块：wss 端口、到期时间、覆盖的名称与地址、CA 下载。
- 测试：新增 `test/tls.test.mjs`（SAN 生成、CA/叶子签发与重签、真实 TLS 握手校验、wss 桥接端到端、CA 下载鉴权）。

## 0.2.2 · 2026-10-31（DeveloperYe fork）

- 支持"隧道终结 TLS、桥绑内网"的部署：新增 `publicUrl`，管理页/连接页的 URL 按公网地址生成（远程运维不再指向 127.0.0.1）。
- `hosts` 白名单同时接受监听端口与 `extensionPort`，隧道以 Host=browser.example.com（无端口或 443/8443）回源也能通过。
- 管理面从"仅环回"放宽为"必须携带每次启动的密钥"：远程运维的人能用，没有密钥的请求（包括公网来的）仍然 404；同一对端的失败按 IP 记数（上限 200 条）。
- 新增 `test/remote.test.mjs` 用例覆盖公网端口/公网 Origin；本地 TLS 终结器 + 真 Chromium 验证了
  "扩展 → wss → 回环桥" 全链路（`work/poc-doyourweb/poc5-wss.mjs`）。

## 0.2.1 · 2026-10-31（DeveloperYe fork）

- 修：管理页把管理密钥写进 `Set-Cookie` 响应头，任何本机进程都能读回来（0.1.7 只把密钥从 HTML 正文挪到响应头，等于没修）。现在管理页/连接页/扩展 zip 都由一个**只交给 DSH、不进任何 HTTP 响应**的每次启动密钥门禁（`?k=` + HttpOnly cookie），裸访问得到说明页。
- 修：`handleHttp` 改成 async 后，畸形请求目标会让 `new URL()` 抛出未处理的 Promise 拒绝 —— 在 Node 24 上等于一条坏请求打死整个 DSH 进程。现在返回 400；`handleUpgrade` 同样加固。
- 修：生成的扩展改成**就地覆盖写**，不再先 `rm` 整个目录——浏览器已加载时重建会把扩展弄坏或删不动；现在只清理多余文件，失败不致命。
- 移除不再使用的 `setupKey`（认证统一到 `manageSecret`）。
- 文档补「管理页只能从 DSH 打开」与「轮换令牌后需在扩展页重新加载」。

## 0.2.0 · 2026-10-30（DeveloperYe fork）

- 通用化：插件启动时按当前配置生成**可直接加载的浏览器扩展**（每个端点一份目录 + zip），里面已写入协议/主机/端口与配对令牌，加载即已连接，不再需要配对码或手填设置。
- 每次安装生成独立的 manifest key（存于 `pairing.json`），生成的扩展有专属 id；仓库里的模板目录仍可用 4 位 PIN 配对作为后备。
- 新增 `extensionScheme` / `extensionPort` / `profiles` / `autoBuild` 配置；端点由 `bind`、`hosts`、`profiles` 推导，通配 bind 不单独生成。
- 连接页第 1 步改为「下载与你配置匹配的扩展」，`/manage` 新增「浏览器扩展」标签页（下载 zip、复制目录、重新生成全部）。
- 新增 `GET /extension.zip?p=<profile>`（仅环回）：远程来源一律 404，因为文件里带令牌。
- 配置/令牌/版本变化时自动重建，未变化时用 `build.json` 指纹跳过；重建失败不影响 PIN 配对。
- 新增 `npm run test:generated`：真 Chromium 加载生成的目录，验证「加载即连上、无需配对」。
- 测试：新增 `test/extension-build.test.mjs`（key 派生、端点推导、生成的目录内容、zip 可解压并用系统 tar 交叉校验、下载仅环回）；修掉浏览器集成测试里 popup 顶层 await 造成的配对偶发失败。

## 0.1.7 · 2026-10-30（DeveloperYe fork）

- 新增远程浏览器：`bind` / `hosts` / `remote` 三个配置项，非环回监听必须显式开启 `remote: true` 并逐条列出允许的 Host 头。
- 扩展新增「协议 / 主机 / 配对令牌」设置：可连局域网地址、隧道域名（wss）或经 SSH 转发的本地端口；远程浏览器用令牌连接，不允许在远端配对。
- 管理面只接受本机连接：`/manage`、`/manage/api`、`/setup`、`/setup/pair` 对非环回对端一律 404，端口映射不再暴露管理能力。
- 管理页不再把管理密钥写进 HTML，改用 HttpOnly + SameSite=Strict cookie；`GET /manage` 读不到密钥。
- 配对码改为 PIN：连接页不再列出待批准请求的验证码，用户需从扩展图标抄 4 位数字输入；连续 5 次错误清空全部待批准请求。旧的 key+id 自助批准路径被移除。
- 应用管理页新增「远程浏览器」区块，显示配对令牌与当前连接地址。
- 修正 README 的本地构建命令（原先固定 `--branch ver0.1.3`）。
- 测试：新增 `test/remote.test.mjs`（Host 白名单、远程不得配对、管理面 loopback 门禁、cookie 鉴权、PIN 匹配与清空）；浏览器集成测试改为读扩展角标 PIN 完成配对。

## 0.1.6 · 2026-10-23

- 拦截最小化窗口的 `-32000` 伪坐标；恢复窗口后重新读取位置。使用 DWM 边界并保留底层输入矩形的哨兵检查，返回坐标诊断，窗口缩放后要求新截图。
- 新增 `app_type`：文本、Enter / Tab / Esc 和组合键可一次提交；支持 UIA 值替换或按键输入。`expect` 可在动作后读取一次并校验指定控件。
- 显式返回驱动 `snapshot_id` 和控件令牌；大树分页复用同一快照，结构化句柄不再被正文截断挤掉。支持按准确角色、名称定位，动作白名单和参数可直接查询。
- 区分投递前拒绝与执行后不确定结果。后台不可用的首步保留快照；旧令牌拒绝会要求刷新，均不再误加副作用锁。
- 工具结果统一归一化为 JSON，修复应用发现中的 `undefined` 等值被 DSH 拒绝的问题。
- 连接页按当前状态展示安装、配对和完成步骤；扩展弹窗可直接打开连接页，端口设置收进折叠区，编辑时不再被刷新覆盖。批注浮窗调整间距、层次和焦点样式，保留拖动、多条草稿和 Enter 操作。
- CEF 空控件树仍需截图定位，部分程序仍拒绝后台输入；提供恢复窗口及前台操作路径，不自动开放调试端口或重启程序。

## 0.1.5 · 2026-10-23

- 支持引用、读取和批注已打开的本地 HTML；需在扩展详情中允许访问文件网址。
- 应用菜单仅显示运行中的窗口并附带本机图标，不再扫描开始菜单。
- 默认先查 MCP，已安装的本地 MCP 直接连接，未安装先询问；没有匹配 MCP 时使用 computer use。窗口尽量可见，允许后台执行。

## 0.1.4 · 2026-10-23

- 修复 `/` 菜单加载被应用管理候选中断的问题，指令、context 和技能不再一直显示空白占位。

## 0.1.3 · 2026-10-22

- 批注浮窗可拖动，按 Enter 加入聊天草稿，Shift+Enter 换行；支持连续添加多条说明和截图，回到聊天后统一发送。
- 草稿追加保留已有文字、引用和附件，客户端确认写入后才显示成功，不再自动提交模型消息。
- `@` 补充开始菜单中的已安装程序，MCP/CLI 不再依赖可见窗口；桌面读取可自动启动或恢复所选程序。
- 新窗口需要新快照，避免旧坐标误操作；启动和窗口匹配失败会返回具体原因。

## 0.1.2 · 2026-10-22

- 新增页面元素批注，可将说明、定位信息和局部截图直接发送到当前会话。
- 新增 `@` Windows 应用引用、程序图标和 `/apps` 管理页，支持 MCP/CLI 发现、连接审批与 Cua Driver 桌面回退。
- 文件、文件夹和对话分组默认显示三条预览，支持展开、收起及原有目录导航。
- CLI 的 stdout、stderr 共用输出预算；MCP 去除重复 JSON，桌面批处理按整批预算返回正文，不输出空文本块。
- 隔离批注输入控件，防止批注文字扩大应用或标签页授权，并恢复批注连接的空闲释放。
- 修改连接器配置时，取消正在安装或握手的旧连接请求，防止旧配置恢复连接或覆盖新配置。

浏览器控制支持 Chrome / Edge，应用枚举仅支持 Windows。WebMCP 仍需浏览器和网站共同支持。真实桌面应用及第三方连接器的兼容性需要分别验证。

## 0.1.1

- 优先使用页面提供的 WebMCP 工具；页面不支持或工具不适合任务时，继续使用 DOM 操作。
- 缓存未变化的工具目录和参数校验器，成功调用后返回新的单次凭据。

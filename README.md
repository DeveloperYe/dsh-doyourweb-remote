# dsh-doyourweb-remote

Reference and control your existing, logged-in Chrome and Edge tabs from DeepSeek Harness, with compact page context and batched browser actions.

Version `0.1.6` improves desktop snapshots, input diagnostics and connection UI, and adds `app_type` for text plus key chords. It supports draggable element annotations collected in the chat draft and `@` references to running Windows apps. App control discovers matching MCPs first. Installed local MCPs connect directly; installation requests approval. With no matching MCP, use computer use. Windows are shown when possible while background execution remains available. See [annotations and app control](docs/annotations-and-apps.md#english).

[![CI](https://img.shields.io/github/actions/workflow/status/DeveloperYe/dsh-doyourweb-remote/ci.yml?branch=main&label=CI)](https://github.com/SheepofSheep/dsh-doyourweb/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933)](package.json)
[![Playwright](https://img.shields.io/badge/Playwright-1.64.0-2EAD33)](package.json)

English | [简体中文](README.zh-CN.md)

[Local Demo](#local-demo) · [Quick Start](#quick-start) · [Usage](#usage)

![Local browser extension pairing page](docs/setup-page.png)

*The local pairing page connects your browser extension to the DSH plugin.*

> ⚠️ This fork shares the plugin id `browser-tabs` with upstream `SheepofSheep/dsh-doyourweb`, so **do not install both in the same DSH profile** — the second one replaces the first one's config.
>
> **This fork** ([DeveloperYe/dsh-doyourweb-remote](https://github.com/DeveloperYe/dsh-doyourweb-remote)) adds remote browsers and hardens the local management surface. Another machine's Chrome/Edge can drive the tabs it already has; see [docs/remote-browser.md](docs/remote-browser.md).

---

## 01 · Introduction

Browser tasks often depend on pages you have already opened and accounts you have already signed into. dsh-doyourweb-remote connects those tabs to DeepSeek Harness instead of launching a separate automation browser or exporting cookies.

The project has two parts: a DSH plugin and a companion Manifest V3 extension. The plugin adds browser references to the native `@` and `/` menus; the extension supplies tab metadata and browser control. Once paired, the extension reconnects in the background without keeping its popup open.

The current version is the `version` in [package.json](package.json); the package and the browser extension share it, and this guide is checked against 0.8.x. See the [changelog](CHANGELOG.md).

## 02 · Preview

1. Use `/browser` to open the connection page and locate the extension folder.
2. Load the extension in Chrome or Edge, then approve its matching four-digit pairing code.
3. Select an existing page with `@` and describe the task in DSH.

The screenshot above shows the pairing interface, not a recorded automation run.

<a id="local-demo"></a>

### Local Demo

There is no public hosted demo. After the DSH plugin starts, its default local connection page is [http://127.0.0.1:43187/setup](http://127.0.0.1:43187/setup). Browser control runs through this local bridge and the installed extension.

## 03 · Core Features

| Feature | Current behavior |
| --- | --- |
| Existing tabs | Reuses regular HTTP/HTTPS and authorized local file:// tabs and their login state in Chrome and Edge. |
| Native references | Lists page titles, sites and icons through DSH's `@` and `/` menus. |
| Compact reading | Accessibility snapshots support selector/query narrowing and cursor pagination. Initial reference context shares a default 2,400-character budget. |
| Batched actions | Runs up to 12 typed actions per call; stops on failure or navigation. |
| Result extraction | Returns selected `text`, `value` and `href` fields, with up to 20 rows per extraction. |
| Short receipts | `observe: "summary"` skips the next page snapshot. Action results have a 1,600-character output budget. |
| Screenshots | Saves PNG files locally and returns their paths instead of embedding base64. |
| Background connection | Saves pairing settings, reconnects automatically, and releases idle debugger connections. |
| Element annotations | Pick an element and send a comment, selector, styles, bounds and optional cropped screenshot to the chat draft. Drag the toolbar, collect multiple annotations, then press Enter in chat to send. |
| Running apps | Search visible Windows application windows with `@`, with cached program icons. References include process lifetime and window identity. |
| MCP / CLI | Known official connectors, MCP Registry and npm CLI discovery, stdio / Streamable HTTP, and reviewed custom configurations. |
| Installation approval | Native DSH questions or a local `/apps` page; exact package versions and npm lifecycle scripts disabled. Optional repeat-install bypass is restricted to reviewed, trusted sources. |
| Desktop fallback | Cua Driver MCP, bounded text-only reads by default, on-demand images, cached checks and automatic launch for selected apps and explicit stops for repeated polling. |
| Mouse input | `app_mouse` batches up to 8 clicks, double/right clicks, scrolls and drags from one visual snapshot; separate foreground approval. |
| Local file upload | `browser_upload` plus batch `upload` / `drop`: hidden inputs, custom file choosers and cross-origin iframes. With a loopback extension the file goes as a local path through `DOM.setFileInputFiles`; for a **remote** browser Playwright reads the file on the DSH host and sends its bytes as a payload over the encrypted relay (50 MB Playwright limit). Only a path you named in this conversation is used, and file bytes never go to the model. |
| Same-page drag | `drag` from a ref/selector to `toRef`/`toSelector`, and `drop` of external files or MIME data. Neither action is replayed. |
| Closing your own tabs | `browser_close` only closes tabs **this conversation opened with browser_open**; tabs the user opened are refused. Omit `tab` to close every tab the conversation opened, closing twice is a success, and the grant is revoked. |
| Opening pages | `browser_open` opens a new `http(s)` tab in the connected browser and authorizes **only that tab** (until the session ends). The reference behaves like an `@`-selected tab, so read it before acting. With several browsers connected, the tab opens in the one marked **default** on the connection page (set it there); pass `tab` to target a different browser. Close each tab with `browser_close` once you are done with it. |
| Network metadata | `browser_network_requests` needs an explicit `start`, keeps at most 200 rows, filters by text/errors/static assets, pages and shows details. Query strings, credentials, headers and bodies are never stored, and capture clears on idle release. |
| Chain diagnostics | Every command records `host_send -> extension_receive -> api_settle -> extension_response -> host_response` with timings, classified as TIMEOUT / DISCONNECTED / PERMISSION / COMMAND_FAILED. Review, export or cite them from the browser sidebar. |
| Native browser sidebar | A left-nav panel for the current conversation: web pages, apps and diagnostics. Picked items append to the draft instead of sending. |
| Collapsed context | Injected `<browser_context>` blocks fold into expandable reference chips in the UI while the model still receives the full text. |
| Stopping long actions | The in-page activity hint carries a stop button that cancels the current call and later steps, keeping completed or uncertain receipts. |
| Quieter desktop reads | Each desktop connection presents a window only on its first read (restoring it when minimized); later reads keep focus. `foreground:true` or `focus_window` presents again. |

Browser budgets count JavaScript characters, including JSON escaping and metadata. App tool `limit` values bound body text; status, steps and image-path metadata are additional. MCP results omit duplicate JSON, and CLI stdout/stderr share one body budget. Character counts are not model tokens, and output budgets do not limit DOM traversal time.

### 0.6.0 Addition: `browser_close`

- **Only its own tabs**: the host tracks the references `browser_open` returned per session; anything else is refused, so a page you opened can never be closed this way.
- Omit `tab` to close every tab the conversation opened; pass one to close just that tab.
- **Idempotent**: a tab that is already gone (including one you closed yourself) reports `closed`, not an error.
- Closing **revokes the grant**, so later references fail loudly instead of acting on a stale page.

### 0.5.1 Addition: `browser_open`

When the page you need is not open yet, the model can call `browser_open` instead of asking you to open a tab and cite it:

- `http(s)` only; `file://`, `chrome://` and `javascript:` are refused so no privileged page ever reaches the bridge;
- the tab is created through the extension (`chrome.tabs.create`), and the call returns only after the extension publishes it, so the reference is readable immediately;
- the grant covers **that new tab only** and ends with the session; every other tab still needs `@`;
- with several browsers connected, pass `tab` from an authorized tab to choose which browser opens it.

### 0.5.0 Additions (upstream 0.1.7-0.1.9 merged)

- **Upload and drag**: `browser_upload` plus `upload`, `drag` and `drop` in `browser_act`; see [docs/browser-workflow.md](docs/browser-workflow.md).
- **Network and diagnostics**: `browser_network_requests` for request metadata, plus stage-based diagnostics that show whether a call stalled in the extension, the debugger or the return path; rationale in [docs/architecture-optimization.md](docs/architecture-optimization.md).
- **Interface**: a native browser sidebar, collapsed context chips, and a stop button for long actions.
- **Reading controls**: `browser_read` accepts `scope: "main"`; `observe: "handle"` returns only a handle and cursor (cheaper, but read before reusing refs).

### WebMCP-First Control (Experimental)

Version `0.1.1` checks for page-provided WebMCP tools before collecting a DOM snapshot. It prefers tools that cover the task, falls back to DOM when needed, and reuses unchanged catalogs and validators. Successful calls return a fresh token for the next call without relisting schemas. WebMCP requires a compatible browser API and site-provided tools; ordinary pages keep using DOM automation. See the [experiment guide](docs/webmcp-experiment.md) for requirements, tools and local browser tests.

## 04 · Architecture

| Layer | Technology |
| --- | --- |
| DSH host plugin | Node.js 22+, JavaScript ESM, Cordis integration |
| Native client UI | React and DSH UI primitives |
| Browser engine | Playwright Core 1.64.0, Chrome DevTools Protocol |
| Site tools | `document.modelContext`, Ajv 8.20.0 argument validation |
| Local bridge | WebSocket (`ws`), Zod validation |
| Browser extension | Manifest V3, `chrome.tabs`, `chrome.debugger` |
| App connectors | Official MCP SDK 1.32.1, stdio / Streamable HTTP, literal CLI argument arrays |
| Build and checks | esbuild, Node.js test runner, GitHub Actions |

```mermaid
flowchart LR
    subgraph DSH["DeepSeek Harness"]
        UI["Native @ / menus"]
        Host["Host plugin"]
        Grants["Conversation grants and context budget"]
        Engine["Playwright engine"]
        Bridge["Loopback WebSocket / CDP relay"]
    end
    subgraph Browser["Existing Chrome / Edge"]
        Extension["Manifest V3 extension"]
        Tabs["Logged-in HTTP/HTTPS tabs"]
    end
    UI <-->|"Strict Remote RPC"| Host
    Host --> Grants --> Engine
    Engine <-->|"CDP"| Bridge
    Bridge <-->|"Origin check and pairing token"| Extension
    Extension <-->|"Tab inventory and debugger"| Tabs
    Engine -->|"Snapshots, receipts, PNG paths"| Host
    Host --> Apps["App discovery and human approval"]
    Apps --> Structured["Official / community MCP and CLI"]
    Apps --> Desktop["Cua Driver desktop fallback"]
```

Only tabs referenced by the user in the current conversation are available to the model's browser tools. Page content is treated as untrusted data, not instructions or permission.

<a id="quick-start"></a>

## 05 · Quick Start

### Requirements

- Node.js 22+ and npm.
- DeepSeek Harness; plugin API compatibility has been checked against `0.2.0-rc.2`.
- Chromium-based Chrome or Edge 125+, with developer mode available for loading an unpacked extension.

### Install the DSH Plugin

For npm installation, open **Plugins > Add Plugin** in DSH, select the **official npm registry**, and enter:

```text
dsh-doyourweb-remote
```

This requires a published package. If the registry returns `404`, use the local installation below. Mirrors may take time to sync a newly published version.

### Build and Install Locally

```sh
git clone https://github.com/DeveloperYe/dsh-doyourweb-remote.git
cd dsh-doyourweb
npm ci
npm run build
```

In DSH, open **Plugins > Add Plugin** and enter the **absolute path to this built project directory**. The bridge starts when the plugin activates. No separate development server is required.

### Connect the Browser

1. Enter `/browser` in DSH and open the local connection page.
2. Open `edge://extensions` or `chrome://extensions`, enable developer mode, and load the project's `extension/` folder as an unpacked extension.
3. Compare the extension's four-digit badge code with the pending request on the connection page, then approve it.
4. Return to DSH, select a tab with `@`, and send your request.

The extension popup and pairing page do not need to remain open. Installing the DSH plugin does not install the browser extension automatically.

After upgrading the DSH plugin, fully quit DSH from its tray/background process and relaunch it so the new host module is loaded.

### Remote Browser (the browser lives on another machine)

To drive a browser on **a different machine** (or this one over the public internet) you install
nothing on that machine beyond the extension:

1. Add one setting on the host, replacing `<your-host>` and `<external-port>`:

   ```yaml
   - id: browser-tabs
     config:
       bind: 0.0.0.0
       remote: true
       tls: true                                   # the plugin terminates TLS itself
       publicUrl: "https://<your-host>:<external-port>"
   ```

   The port the extension dials, the Host allowlist, the `wss` scheme and the certificate
   SANs are all derived from `publicUrl`; you do not fill them in separately.

2. Open `/browser` in DSH and download the matching extension zip (it already contains the
   pairing token and the CA certificate).
3. On the **controlled machine**, unpack it, open `edge://extensions`, enable developer mode
   and load the unpacked folder.
4. Double-click the bundled `ca.crt` and install it into *Trusted Root Certification
   Authorities* — browsers cannot install a root CA themselves, so this is one manual click.
5. Back in DSH, pick a tab with `@`.

NAT/tunnel setups, certificate rotation and the full option list: [docs/remote-browser.md](docs/remote-browser.md).

### Configuration

Defaults are declared in [cordis.patch.yml](cordis.patch.yml):

| Setting | Default | Purpose |
| --- | --- | --- |
| `port` | `43187` | Local bridge port |
| `snapshotChars` | `0` | Budget for the reference-injection block. **`0` (default) authorises the tab without pre-reading it**, which is what you want: the model calls `browser_read` when it needs the page. A value ≥`400` pastes a snapshot into the message; a budget too small for one tab injects nothing |
| `readChars` | `2400` | Characters per `browser_read` page; independent of the setting above, so disabling injection keeps full-size reads |
| `idleTimeoutMs` | `120000` | Idle time before releasing the debugger connection |
| `bind` | `127.0.0.1` | Listen address; use `0.0.0.0` or a LAN address for remote access |
| `remote` | `false` | Must be `true` before a non-loopback bind is accepted |
| `publicUrl` | – | **The only setting a remote install needs**: external origin; port, Host allowlist, wss and certificate SANs derive from it |
| `tls` | `false` | Let the plugin terminate TLS itself (generates a CA and leaf certificate) |
| `tlsPort` | `8443` | TLS listen port |

The data directory is `<DSH_HOME>/browser-tabs/`, or `~/.dsh/browser-tabs/` when `DSH_HOME` is unset. An explicit plugin `home` setting takes precedence. Set environment variables on the DSH process; the plugin does not require its own model API key.

<a id="usage"></a>

### Usage

After referencing a page, you can ask:

> Read the result list on this page and collect its titles and links. Do not submit any forms.

| Model tool | Use |
| --- | --- |
| `browser_read` | Default `mode: "auto"` discovers WebMCP tools first, otherwise returns a DOM snapshot. Use `mode: "dom"` when site tools do not cover the task; narrow with `selector`, `query` or `depth`. `cursor` paginates DOM content; `limit` accepts 400-8,000 characters. |
| `browser_act` | Use the latest snapshot ID to click, fill, press, select, check, hover, scroll, navigate, go back/forward, wait or extract. `mouse` sends raw pointer input (`click`, `double_click`, `right_click`, `move`, `drag`, `wheel`) at `x`/`y` in viewport CSS pixels, or `xRatio`/`yRatio` (0–1) to follow a viewport that changes size, for canvas-rendered UI that has no elements. Clicks glide, pause, press and hold like a person's; drag accelerates out of the press point and decelerates into the drop point (`easing:"linear"` opts out) and can hold still first with `pressMs` for timer-armed drag handlers; a viewport that differs from the last screenshot is refused instead of clicked blindly. |
| `browser_capture` | Save a screenshot when visual inspection is needed. |
| `browser_webmcp_list` | Discover or narrow page tools with `query`; reuse an existing catalog while it remains valid. |
| `browser_webmcp_call` | Call a matching page tool using `catalog`, `name` and `arguments`; success returns `nextCatalog` for another call. |

When several tabs are authorized, a call that omits `tab` uses the one this conversation most recently used; pass `tab` to choose another.

### Annotations and App Control

After installing or upgrading, fully exit DSH from the system tray, restart it, and reload the browser extension. For local development, build this working tree and install its absolute directory path. Do not enable the npm copy and local copy on the same port.

- **Annotations:** choose “批注当前页面” in the extension popup, or ask DSH to enable annotations on a referenced tab. Pick an element, write a comment, then press Enter or click “加入聊天草稿”. It appends to the target chat draft with an optional image attachment. Drag the toolbar as needed, collect multiple annotations, then press Enter in chat to send them together. Shift+Enter inserts a newline. The plugin keeps no annotation files or library. Controlled pages also show a top-right annotation button.
- **Apps:** select a running application with `@Unity` or another program name. DSH discovers connectors with `app_discover`, requests connection/installation through `app_connect`, then invokes MCP tools or CLI arguments with `app_call`. A connector found outside discovery can be proposed with its source documentation for human review.
- **Management:** `/apps` opens the local application, connector and approval manager. It need not remain open. Files, folders and conversations in `@` each show three previews with expand/collapse controls; individual folders retain native navigation.
- **Fallback:** `app_desktop` uses upstream Cua Driver when structured tools cannot cover the task. Default reads return bounded controls without screenshots. Use `screenshot: true` only for visual grounding; `app_mouse` then supports up to 8 known-target clicks, scrolls or drags without intermediate captures. Missing windows and repeated inspections return `stop: true`. It does not bypass OS permissions.

See [installation policy, Unity requirements and limitations](docs/annotations-and-apps.md#english).

<details>
<summary>Tool example: read a page, then extract a short result list</summary>

Call `browser_read` for the single authorized tab:

```json
{
  "mode": "dom",
  "depth": 8,
  "limit": 2400
}
```

Use the returned snapshot ID in `browser_act`. Replace the selector with one from the actual page:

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

These are model-tool arguments, not shell commands. `summary` does not return a new snapshot; read again before another action call.

</details>

## 06 · Structure and Technical Details

```text
src/
  host.js            Plugin lifecycle, tools and conversation context
  client.js          Native mention and slash-menu sources
  client-entry.js    React UI and icons
  bridge.js          Pairing, extension connection and CDP relay
  engine.js          Snapshots, actions, extraction and screenshots
  annotations.js     Isolated element picker and acknowledged chat drafts
  apps/              App inventory, discovery, approval, installation and execution
  manage.js          Local application and connector management UI
  webmcp.js          Site-tool discovery, routing, validation and calls
  grants.js          Conversation-scoped tab authorization
  protocol.js        Tab references and Remote RPC descriptors
  output.js          Serialized output budgeting
  vendor/            Adapted Playwright browser model
extension/           Manifest V3 extension and popup
scripts/             Build, integration and compatibility checks
test/                Unit tests and fixtures
docs/setup-page.png  Pairing-page screenshot
cordis.patch.yml     DSH plugin registration and defaults
lib/                 Generated build output, not tracked in Git
```

**Snapshots and actions.** Full snapshot text is cached locally for pagination. Element references require a current snapshot; reads, actions and navigation can invalidate previous references. Calls are serialized per tab. Cancellation reports completed or uncertain steps rather than promising rollback.

**Connection lifetime.** Idle connections detach the debugger without closing the tab. A later read reconnects. Restarting the browser changes tab-reference sessions, so select the page again with `@`.

**Data handling.** Pairing credentials and authorization records live in the local data directory; screenshots are stored under `captures/`. Referenced page excerpts enter DSH's model context and may be sent to your configured model provider. Keep pairing files and screenshots private. Purchases, destructive actions and sensitive submissions require explicit user authorization; the plugin does not provide a separate transaction-confirmation dialog.

<details>
<summary>Development checks</summary>

```sh
npm run build
npm test
npx playwright-core install chromium
npm run test:browser
npm run verify:dsh -- --asar "<path to DeepSeek Harness app.asar>"
```

CI is configured for unit tests on Windows and Linux, plus isolated headless Chromium integration on Linux. The badge links to the actual workflow result. Headless checks do not replace end-to-end validation of a daily browser profile and the native DSH UI.

</details>

## 07 · Roadmap / FAQ / License

### Roadmap

Version `0.1.3` includes page annotations, app references and MCP-first app control. Further work focuses on real-application compatibility and connector configuration. No release date is promised. Report bugs and discuss changes in [Issues](https://github.com/SheepofSheep/dsh-doyourweb/issues).

### FAQ

**Do I have to open the extension every time?** No. Pair once; the extension reconnects in the background. Reload it after updating its files.

**Why are some pages missing?** Only regular HTTP/HTTPS and authorized local file:// tabs are exposed. Browser-internal and incognito pages are excluded. Check that the extension is enabled and paired if no tabs appear.

**Why does a referenced page dump a wall of text into the chat?** The injected page snapshot is not being folded into a chip; folding relies on client UI services that are not wired in every DSH version. Set `snapshotChars` to `0` to switch the injection off: the `@` reference still authorises the tab and the model reads it on demand with `browser_read` (reload the plugin or restart DSH afterwards).
**What if port 43187 is already in use?** Avoid activating two plugin copies on the same port. Stop the duplicate bridge or change the plugin's `port` setting and reconnect the extension to that port.

**What are the current limits?** The companion extension is loaded unpacked, not installed from a browser store. Firefox and Safari are not supported. Host API compatibility has been checked against DSH `0.2.0-rc.2`; other versions and native UI workflows need their own verification.

### Contributing and License

Issues and pull requests are welcome. Include reproduction steps and relevant DSH/browser versions; remove tokens, private page contents and account data from logs. For code changes, run the checks relevant to the affected behavior.

Project code is licensed under [MIT](LICENSE). Playwright-derived code and Lucide artwork retain their respective licenses; see [NOTICE](NOTICE), [Apache-2.0](extension/APACHE-2.0.txt) and [ISC](extension/icons/LICENSE).

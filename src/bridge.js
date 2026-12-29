import http from "node:http";
import https from "node:https";
import { X509Certificate } from "node:crypto";
import { EventEmitter } from "node:events";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Read a socket counter without letting a torn-down socket throw. */
const socketBytes = (socket, name) => {
  try { return socket?.[name] ?? null; } catch { return null; }
};
import { WebSocketServer, WebSocket } from "ws";
import { chromium } from "playwright-core";
import { BrowserModel } from "./vendor/browser-model.js";
import { extensionId, Pairings, pinnedExtensionId } from "./pairing.js";
import { buildExtension, configFingerprint, extensionProfiles, generateManifestKey, zipDirectory } from "./extension-build.js";
import { ensureLocalCertificate } from "./tls.js";
import { canControl, parseRef, tabRef } from "./protocol.js";
import { managementPage } from "./manage.js";
import { Diagnostics } from "./diagnostics.js";

export { extensionId } from "./pairing.js";

/** Failed management autorisation attempts from one peer before it cools down. */
const THROTTLE_LIMIT = 10;
const THROTTLE_WINDOW_MS = 60000;

export function sameSecret(actual, expected) {
  const a = Buffer.from(actual || ""), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * True when an extension socket came from this machine. Only then do the browser and this
 * bridge share a filesystem — which is what lets an upload name a path instead of sending bytes.
 * `remote` is the `address:port` recorded on the websocket upgrade.
 */
export function sharesFilesystem(remote) {
  const address = String(remote || "").replace(/:\d+$/, "");
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Shown to anything that reaches loopback without the management secret. */
function deniedPage() {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>DSH DoYourWeb</title>
<style>body{margin:0;padding:48px 20px;font:14px/1.7 system-ui,"Microsoft YaHei",sans-serif;color:#253b38;background:#f2f5f3}main{max-width:640px;margin:auto;background:#fff;border:1px solid #dce5df;border-radius:16px;padding:26px}h1{font-size:20px;margin:0 0 10px}code{background:#f2f6f3;border-radius:6px;padding:2px 6px}</style>
<main><h1>这个页面只能从 DSH 内部打开</h1>
<p>请回到 DSH：输入 <code>/apps</code> 打开应用管理，或输入 <code>/browser</code> 打开连接页面，链接会带着本次启动的管理密钥。</p>
<p>浏览器扩展不需要这个页面：下载好的扩展直接「加载解压的扩展」即可。</p></main></html>`;
}

export class BrowserBridge extends EventEmitter {
  constructor({ home, port = 43187, extensionSource, idleTimeoutMs = 120000, bind = "127.0.0.1", hosts = [], remote = false,
    extensionScheme = "ws", extensionPort, extensionProfiles: profiles = [], autoBuild = true, publicUrl,
    tls = false, tlsPort = 8443, tlsIps = [], portFallback = false, tlsPortFallback = false,
    diagnostics = new Diagnostics(), heartbeatMs = 20000 } = {}) {
    super();
    this.home = home;
    // Every live extension socket, so the setup page and a machine-readable snapshot can
    // answer "how many browsers are actually connected right now".
    this.connections = new Set();
    this.connectionsFile = home ? path.join(home, "connections.json") : undefined;
    this.upgradesFile = home ? path.join(home, "upgrades.json") : undefined;
    this.upgradeLog = [];
    this.tlsHandshakeNotice = 0;
    this.upgradeWrite = undefined;
    this.connectionWrites = Promise.resolve();
    this.port = port;
    this.bind = String(bind || "127.0.0.1");
    this.hosts = (Array.isArray(hosts) ? hosts : []).map(entry => String(entry).trim().toLowerCase()).filter(Boolean);
    this.remote = remote === true;
    this.extensionScheme = extensionScheme === "wss" ? "wss" : "ws";
    this.extensionPort = extensionPort;
    this.extensionProfilesConfig = Array.isArray(profiles) ? profiles : [];
    this.publicUrl = publicUrl ? String(publicUrl) : undefined;
    this.tlsEnabled = tls === true;
    this.tlsPort = Number.isFinite(Number(tlsPort)) && Number(tlsPort) >= 0 ? Number(tlsPort) : 8443;
    this.tlsIps = (Array.isArray(tlsIps) ? tlsIps : []).map(value => String(value).trim()).filter(Boolean);
    this.deriveFromPublicUrl();
    this.tlsActive = false;
    this.portFallback = portFallback === true;
    this.portFallbackUsed = false;
    this.tlsPortFallback = tlsPortFallback === true;
    this.tlsPortFallbackUsed = false;
    this.managementFailures = new Map();
    this.autoBuild = autoBuild !== false;
    this.extensionOutDir = path.join(home || ".", "extensions");
    this.extensionBuilds = [];
    this.extensionSource = extensionSource || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../extension");
    this.profiles = new Map();
    this.relays = new Map();
    this.pending = new Map();
    this.detachments = new Map();
    // Chosen on the setup page: which connected browser browser_open prefers when the caller names
    // no tab. Kept beside pairing.json so it survives restarts without touching the DSH config.
    this.preferencesFile = home ? path.join(home, "preferences.json") : undefined;
    this.preferences = {};
    this.preferencesWrite = Promise.resolve();
    this.idleTimeoutMs = idleTimeoutMs;
    this.pairings = new Pairings();
    // The management surface is gated by a secret that is never written into any
    // HTTP response: DSH opens the page with ?k=<secret>, everything else gets an
    // explanation page. A local process can reach loopback but cannot read this.
    this.manageSecret = randomBytes(32).toString("hex");
    this.pairingFailures = 0;
    this.sequence = 0;
    this.diagnostics = diagnostics;
    // A service worker can be suspended without a close frame, leaving a half-open socket
    // that still owns a profile. Ping each client and drop the ones that stop answering.
    this.heartbeatMs = Math.max(100, Number(heartbeatMs) || 20000);
    this.heartbeat = undefined;
  }

  /** Whether the bridge listens only on this machine. */
  localBind() {
    return ["127.0.0.1", "::1", "localhost"].includes(this.bind.toLowerCase());
  }

  /**
   * A single publicUrl is enough for a fresh install: the port the extension dials, the
   * scheme it speaks and the Host header it sends are all derived from it. Explicit
   * values always win, so deployments that need split settings keep working.
   */
  deriveFromPublicUrl() {
    if (!this.publicUrl) return;
    let parsed;
    try {
      parsed = new URL(this.publicUrl.includes("://") ? this.publicUrl : `https://${this.publicUrl}`);
    } catch { return; }
    const host = (parsed.hostname || "").toLowerCase();
    if (!host) return;
    // The extension dials the port the outside world sees, which is not necessarily the
    // one this process listens on.
    if (this.extensionPort === undefined || this.extensionPort === null || this.extensionPort === "") {
      if (parsed.port) this.extensionPort = Number(parsed.port);
    }
    // The Host header a browser sends for that URL must pass the allowlist.
    const bare = entry => (/^(\[[^\]]+\]|[^:]+)/.exec(entry)?.[1] || "").toLowerCase();
    if (!this.hosts.some(entry => bare(entry) === host)) this.hosts.push(host);
    // An https public URL means the browser can only reach us over TLS.
    if (["https:", "wss:"].includes(parsed.protocol) && this.extensionScheme !== "wss") this.extensionScheme = "wss";
  }

  /**
   * Host headers this bridge answers to before any routing happens. Loopback is
   * always accepted so a local browser keeps working when the bridge is published
   * for a remote one; every additional name must be configured explicitly.
   */
  hostAllowed(header) {
    if (typeof header !== "string" || !header) return false;
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(header.trim());
    if (!match) return false;
    // A tunnel terminates TLS on its own port (443, or 8443) and forwards the Host it
    // received, so the listen port is not the only acceptable one.
    const ports = new Set([String(this.port)]);
    if (this.extensionPort) ports.add(String(this.extensionPort));
    if (this.tlsActive) ports.add(String(this.tlsPort));
    if (match[2] !== undefined && !ports.has(match[2])) return false;
    const allowed = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
    if (!this.localBind()) allowed.add(this.bind.toLowerCase());
    for (const entry of this.hosts) {
      const bare = /^(\[[^\]]+\]|[^:]+)/.exec(entry)?.[1];
      if (bare) allowed.add(bare.toLowerCase());
    }
    return allowed.has(match[1].toLowerCase());
  }

  /** The origin a human's browser should use for this bridge. */
  publicOrigin() {
    if (this.publicUrl) return String(this.publicUrl).replace(/\/+$/, "");
    return `http://127.0.0.1:${this.port}`;
  }

  /** A management URL carrying the per-start secret DSH hands to the browser. */
  secretUrl(pathname) {
    return `${this.publicOrigin()}${pathname}?k=${this.manageSecret}`;
  }

  manageUrl() { return this.secretUrl("/manage"); }

  setupUrl() { return this.secretUrl("/setup"); }

  /** The request already presented the management secret, in the URL or a cookie. */
  authorized(request, url) {
    const cookie = /(?:^|;\s*)dsh_manage=([0-9a-f]{32,})/.exec(request.headers.cookie || "")?.[1];
    return sameSecret(url.searchParams.get("k") ?? "", this.manageSecret)
      || sameSecret(request.headers["x-dsh-key"], this.manageSecret)
      || sameSecret(cookie, this.manageSecret);
  }

  /** Management, setup and pairing exist only for connections from this machine. */
  static loopback(request) {
    const address = request.socket?.remoteAddress;
    return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
  }

  /**
   * The address a remote extension should use, shown on the management page.
   * Plain ws is the direct case; a TLS terminator (Cloudflare tunnel, Caddy,
   * nginx) publishes the same bridge as wss://<hostname>/extension.
   */
  endpointDescription() {
    // Report what a browser has to dial, not what we listen on: a public URL or an
    // active TLS listener changes both the scheme and the port.
    if (this.publicUrl) {
      try {
        const url = new URL(this.publicUrl.includes("://") ? this.publicUrl : `https://${this.publicUrl}`);
        const scheme = ["https:", "wss:"].includes(url.protocol) ? "wss" : "ws";
        if (url.host) return `${scheme}://${url.host}/extension`;
      } catch { /* fall through to the local forms */ }
    }
    if (this.tlsActive) {
      const host = this.hosts[0] || "127.0.0.1";
      return `wss://${host}:${this.extensionPort || this.tlsPort}/extension`;
    }
    const host = this.hosts[0] || (this.localBind() ? "127.0.0.1" : this.bind);
    return `ws://${host}:${this.port}/extension`;
  }

  /**
   * Load the pairing token and the extension identity. The companion extension is
   * loaded by the user straight from `extension/`, which pins its own manifest key,
   * so nothing is generated or copied into it; only the token lives in `home`.
   */
  async prepareExtension() {
    await mkdir(this.home, { recursive: true });
    const settingsPath = path.join(this.home, "pairing.json");
    try { this.settings = JSON.parse(await readFile(settingsPath, "utf8")); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.settings = { token: randomBytes(32).toString("hex") };
      await writeFile(settingsPath, JSON.stringify(this.settings), { mode: 0o600, flag: "wx" });
    }
    if (this.preferencesFile) {
      try { this.preferences = JSON.parse(await readFile(this.preferencesFile, "utf8")) ?? {}; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    if (!/^[0-9a-f]{64}$/.test(this.settings.token ?? "")) {
      throw new Error("pairing.json has no usable token; delete it and restart the plugin to pair the extension again");
    }
    // Every installation gets its own manifest key, so the generated extension has
    // an id nobody else can claim and the stock template keeps working as a fallback.
    if (typeof this.settings.key !== "string" || !this.settings.key.length) {
      this.settings.key = generateManifestKey();
      await writeFile(settingsPath, JSON.stringify(this.settings), { mode: 0o600 });
    }
    this.extensionPath = this.extensionSource;
    this.manifest = JSON.parse(await readFile(path.join(this.extensionSource, "manifest.json"), "utf8"));
    this.id = pinnedExtensionId(this.manifest);
    this.installId = extensionId(this.settings.key);
    try { this.version = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version; }
    catch { this.version = this.manifest.version; }
  }

  /** Whether a WebSocket origin may talk to this bridge at all. */
  /**
   * Record one WebSocket upgrade attempt. The ring buffer keeps the file small; the token
   * itself is never written, only its length, so the snapshot can be pasted in a bug report.
   */
  /** Append one entry to the diagnostics ring buffer and publish it. */
  noteEvent(entry) {
    this.upgradeLog.push({ at: new Date().toISOString(), ...entry });
    if (this.upgradeLog.length > 60) this.upgradeLog.splice(0, this.upgradeLog.length - 60);
    this.diagnostics?.record?.({ phase: entry.accepted ? "upgrade-accepted" : "upgrade-rejected", error: entry.reason });
    void this.publishUpgrades();
  }

  noteUpgrade(request, reason, accepted) {
    const parts = String(request.headers["sec-websocket-protocol"] || "").split(",").map(part => part.trim());
    this.noteEvent({
      accepted,
      reason,
      host: String(request.headers.host || "").slice(0, 120),
      origin: String(request.headers.origin || "").slice(0, 120),
      path: String(request.url || "").slice(0, 160),
      protocolCount: parts.filter(Boolean).length,
      tokenLength: (parts[1] || "").length,
      remote: String(request.socket?.remoteAddress || ""),
      userAgent: String(request.headers["user-agent"] || "").slice(0, 120),
    });
  }

  /** Write the snapshot, coalescing bursts so a reconnect loop cannot hammer the disk. */
  async publishUpgrades() {
    if (!this.upgradesFile || this.upgradeWrite || this.closing) return;
    this.upgradeWrite = (async () => {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (this.closing) return;
      try {
        await writeFile(this.upgradesFile, `${JSON.stringify({ updated: new Date().toISOString(), entries: this.upgradeLog }, null, 2)}\n`, { mode: 0o600 });
      } catch { /* diagnostics must never break the bridge */ }
      finally { this.upgradeWrite = undefined; }
    })();
  }

  trustedOrigin(origin) {
    return origin === `chrome-extension://${this.id}` || origin === `chrome-extension://${this.installId}`;
  }

  /** Endpoints this install can hand out as ready-made extensions. */
  extensionProfiles() {
    // When the bridge terminates TLS itself every published endpoint is wss on the
    // TLS port; otherwise the operator's own terminator decides scheme and port.
    const scheme = this.tlsActive ? "wss" : this.extensionScheme;
    // The port the extension dials is whatever the NAT forwards from outside, which
    // is not necessarily the port this process listens on (external 9443 -> internal
    // 8443 is fine). extensionPort wins when set; otherwise they are the same.
    const publicPort = this.tlsActive ? (this.extensionPort || this.tlsPort) : this.extensionPort;
    const hosts = this.tlsActive ? [...this.hosts, ...this.tlsIps] : this.hosts;
    return extensionProfiles({ bind: this.bind, port: this.port, hosts, scheme, publicPort, profiles: this.extensionProfilesConfig });
  }

  /**
   * Materialise one loadable extension per endpoint under `<home>/extensions`, plus
   * a zip for each so the folder can be copied to another machine. Rebuilds only
   * when the endpoint set, the token or the version changed, unless forced.
   */
  async buildExtensions({ force = false } = {}) {
    const profiles = this.extensionProfiles();
    const markerPath = path.join(this.extensionOutDir, "build.json");
    const fingerprint = configFingerprint({ profiles: profiles.map(({ key, host, port, scheme }) => ({ key, host, port, scheme })),
      token: this.settings.token, key: this.settings.key, version: this.version });
    if (!force) {
      try {
        const marker = JSON.parse(await readFile(markerPath, "utf8"));
        if (marker.fingerprint === fingerprint) { this.extensionBuilds = marker.builds; return this.extensionBuilds; }
      } catch { /* Nothing built yet. */ }
    }
    await mkdir(this.extensionOutDir, { recursive: true });
    const builds = [];
    for (const profile of profiles) {
      const dir = path.join(this.extensionOutDir, profile.key);
      const built = await buildExtension({ source: this.extensionSource, outDir: dir, profile,
        token: this.settings.token, key: this.settings.key, version: this.version,
        ca: this.tlsActive && this.ca ? { der: this.ca.caDer } : undefined });
      const zip = await zipDirectory(dir, path.join(this.extensionOutDir, `${profile.key}.zip`));
      builds.push({ key: profile.key, label: profile.label, endpoint: built.endpoint, dir, zip: zip.file,
        entries: zip.entries, bytes: zip.bytes, id: this.installId });
    }
    await writeFile(markerPath, JSON.stringify({ fingerprint, builtAt: new Date().toISOString(), builds }), { mode: 0o600 });
    this.extensionBuilds = builds;
    return builds;
  }

  /**
   * Start listening. Exposing the bridge beyond this machine is an explicit
   * decision: a non-loopback bind without `remote: true` is refused so a typo in
   * the settings cannot publish browser control to the network.
   */
  /**
   * Serve the same routes over TLS from inside this process: no reverse proxy, no
   * certificate tooling, nothing to install on this machine. The plain listener on
   * 127.0.0.1 stays for the CDP relay and local use.
   */
  async startTls() {
    const hostnames = [...this.hosts];
    if (this.publicUrl) {
      try { hostnames.push(new URL(this.publicUrl).hostname); } catch { /* publicUrl may be a bare host */ }
    }
    if (!["127.0.0.1", "0.0.0.0", "::"].includes(this.bind)) hostnames.push(this.bind);
    const material = await ensureLocalCertificate({ dir: path.join(this.home, "tls"), hostnames, ips: this.tlsIps });
    this.ca = material;
    this.tlsServer = https.createServer({ cert: material.certPem, key: material.keyPem }, (request, response) => {
      // A page-rendering bug must never escape into the event loop: an unhandled rejection
      // there exits the whole host, which is exactly how one missing method killed DSH.
      void this.handleHttp(request, response).catch(error => this.failRequest(request, response, error));
    });
    // A failed TLS handshake is the one failure a browser reports only as "connection reset",
    // with nothing on this side to look at: the socket is torn down before any HTTP exists. It
    // is recorded here so an operator can tell a client that rejects the certificate from a
    // middlebox that resets the handshake or a client that simply never sends one.
    this.tlsServer.on("tlsClientError", (error, socket) => {
      this.noteEvent({ accepted: false, reason: "tls-handshake-failed",
        detail: String(error?.code || error?.message || "unknown").slice(0, 160),
        remote: String(socket?.remoteAddress || "") });
    });
    // A completed handshake is recorded too: it proves the certificate was accepted and moves
    // the investigation to the HTTP/WebSocket layer above it.
    this.tlsServer.on("secureConnection", socket => {
      if (this.tlsHandshakeNotice && Date.now() - this.tlsHandshakeNotice < 5000) return;
      this.tlsHandshakeNotice = Date.now();
      this.noteEvent({ accepted: true, reason: "tls-handshake",
        detail: `${socket.getProtocol?.() || "?"} ${socket.getCipher?.()?.name || ""} sni=${socket.servername || "-"}`.slice(0, 160),
        bytesRead: socketBytes(socket, "bytesRead"),
        bytesWritten: socketBytes(socket, "bytesWritten"),
        remote: String(socket.remoteAddress || "") });
    });
    this.tlsServer.on("upgrade", (request, socket, head) => this.handleUpgrade(request, socket, head));
    // Byte accounting happens on the raw socket: by the time tlsClientError fires the TLS socket
    // is already torn down and its counters read zero, which hides the interesting distinction.
    // Here a socket that closes without ever completing a handshake reports exactly how many
    // bytes did arrive, separating "the client sent nothing" from "the first flight was cut off".
    this.tlsServer.on("connection", raw => {
      const opened = Date.now();
      let secured = false;
      raw.on("secure", () => { secured = true; });
      raw.on("close", () => {
        if (secured) return;
        this.noteEvent({ accepted: false, reason: "tls-handshake-incomplete",
          detail: `${Date.now() - opened}ms without a finished handshake`,
          bytesRead: socketBytes(raw, "bytesRead"),
          bytesWritten: socketBytes(raw, "bytesWritten"),
          remote: String(raw.remoteAddress || "") });
      });
    });
    const listenTls = requested => new Promise((resolve, reject) => {
      const onError = error => { this.tlsServer.off("listening", onListening); reject(error); };
      const onListening = () => { this.tlsServer.off("error", onError); resolve(); };
      this.tlsServer.once("error", onError);
      this.tlsServer.once("listening", onListening);
      this.tlsServer.listen(requested, this.bind);
    });
    try {
      await listenTls(this.tlsPort);
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      if (!this.tlsPortFallback) {
        throw new Error(`Browser bridge TLS port ${this.tlsPort} is already in use; stop whatever owns it or set a different "tlsPort" in the plugin settings.`);
      }
      await listenTls(0);
      this.tlsPortFallbackUsed = true;
    }
    this.tlsPort = this.tlsServer.address().port;
    this.tlsActive = true;
  }

  /**
   * One WebSocket upgrade. Host allowlist first, then the extension origin, then
   * either the paired token or — for a socket on this machine only — a pairing
   * request. A published bridge therefore never pairs a remote browser.
   */
  handleUpgrade(request, socket, head) {
    // Every branch records why it happened. Extension outages used to be invisible from this
    // side: a rejected upgrade closed the socket and left nothing behind, so an operator could
    // not tell a bad token from an untrusted CA or a wrong Host header.
    const reject = reason => {
      this.noteUpgrade(request, reason, false);
      socket.destroy();
    };
    if (!this.hostAllowed(request.headers.host)) return reject("host-not-allowed");
    // Same rule as handleHttp: a malformed target must not throw inside an event
    // handler, where it would surface as an uncaught exception.
    let pathname;
    try { pathname = new URL(request.url, "http://127.0.0.1").pathname; }
    catch { return reject("malformed-url"); }
    if (pathname === "/extension") {
      const protocols = (request.headers["sec-websocket-protocol"] || "").split(",").map(s => s.trim());
      if (!this.trustedOrigin(request.headers.origin)) return reject("origin-not-trusted");
      if (sameSecret(protocols[1], this.settings.token)) this.ws.handleUpgrade(request, socket, head, ws => {
        this.noteUpgrade(request, "accepted", true);
      // Diagnostic identity: two entries with the same UA and profile mean one browser is
      // opening several sockets; differing UAs mean several browsers or installs.
      ws.upgrade = { remote: `${socket.remoteAddress || "?"}:${socket.remotePort || 0}`,
        ua: String(request.headers["user-agent"] || "").slice(0, 300) };
      this.acceptExtension(ws);
    });
      else if (protocols[1] === undefined && BrowserBridge.loopback(request) && request.headers.origin === `chrome-extension://${this.id}`) {
        this.ws.handleUpgrade(request, socket, head, ws => this.acceptPairing(ws));
      } else if (protocols[1] === undefined) reject("no-token");
      else reject("token-mismatch");
    } else {
      const relay = this.relays.get(pathname);
      if (!relay) return reject("unknown-relay-path");
      if (request.headers.origin) return reject("relay-origin");
      if (!sameSecret(request.headers.authorization, `Bearer ${this.settings.token}`)) return reject("relay-authorization");
      if (relay.ws) return reject("relay-busy");
      this.ws.handleUpgrade(request, socket, head, ws => this.acceptCDP(relay, ws));
    }
  }

  /**
   * Start listening. Exposing the bridge beyond this machine is an explicit
   * decision: a non-loopback bind without `remote: true` is refused so a typo in
   * the settings cannot publish browser control to the network.
   */
  async start() {
    await this.prepareExtension();
    if (!this.localBind() && !this.remote) {
      throw new Error(`Refusing to listen on ${this.bind}: set "remote: true" in the plugin settings to accept browser connections from other machines, and list every hostname the extensions will use in "hosts".`);
    }
    this.server = http.createServer((request, response) => {
      void this.handleHttp(request, response).catch(error => this.failRequest(request, response, error));
    });
    this.ws = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
    // A browser answers WebSocket pings from its network stack even after the extension
    // worker was suspended, so pong says nothing about liveness. The extension itself
    // pings every 20s, so only silence in *application* messages means it is gone.
    this.heartbeat = setInterval(() => {
      const now = Date.now();
      const idle = this.heartbeatMs * 3;
      for (const client of this.ws?.clients || []) {
        if (client.lastSeen && now - client.lastSeen > idle) client.terminate?.();
      }
    }, this.heartbeatMs);
    this.heartbeat.unref?.();
    this.server.on("upgrade", (request, socket, head) => this.handleUpgrade(request, socket, head));
    const listen = requested => new Promise((resolve, reject) => {
      const onError = error => { this.server.off("listening", onListening); reject(error); };
      const onListening = () => { this.server.off("error", onError); resolve(); };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(requested, this.bind);
    });
    try {
      await listen(this.port);
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      // DSH web and the desktop app can run side by side on one machine and would
      // both want the default port. With the default (not an explicit setting) take
      // an ephemeral one instead of failing: the generated extension embeds whatever
      // port was actually used, so nothing else has to change.
      if (!this.portFallback) {
        throw new Error(`Browser bridge port ${this.port} is already in use. Another DSH instance, another application, or a bridge leaked by an older plugin version owns it; stop that instance or set a different "port" in the plugin settings.`);
      }
      await listen(0);
      this.portFallbackUsed = true;
    }
    this.port = this.server.address().port;
    this.url = `http://127.0.0.1:${this.port}/setup`;
    if (this.tlsEnabled) await this.startTls();
    // Ready-to-load copies for every configured endpoint. Failure here must not
    // stop the bridge: the stock folder plus PIN pairing still work without them.
    if (this.autoBuild) {
      try { await this.buildExtensions(); }
      catch (error) { this.extensionBuildError = error.message; }
    }
  }

  /** Hand the token to the extension whose pairing request the user approved. */
  approvePairing(id) {
    const pairing = this.pairings.take(id);
    if (pairing === undefined) return false;
    if (pairing.socket.readyState !== WebSocket.OPEN) return false;
    pairing.socket.send(JSON.stringify({ method: "dsh.paired", params: { token: this.settings.token, port: this.port } }));
    // The extension stores the token and reconnects authenticated, so this
    // request-only socket never becomes a control channel.
    pairing.socket.close(1000, "Paired");
    return true;
  }

  acceptPairing(ws) {
    const pairing = this.pairings.request(ws);
    if (pairing === undefined) return ws.close(1008, "Too many pairing requests");
    ws.on("error", () => {});
    const expiry = setTimeout(() => {
      this.pairings.drop(ws);
      ws.close(1000, "Pairing expired");
    }, this.pairings.ttlMs);
    expiry.unref();
    ws.on("close", () => { clearTimeout(expiry); this.pairings.drop(ws); });
    ws.send(JSON.stringify({ method: "dsh.pairing", params: {
      id: pairing.id, code: pairing.code, expiresAt: pairing.expires, port: this.port,
    } }));
  }

  async handleHttp(request, response) {
    // A malformed request target must never escape as an unhandled rejection: Node
    // would terminate the whole DSH process on one bad request.
    let url;
    try { url = new URL(request.url, "http://127.0.0.1"); }
    catch { response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Bad request"); return; }
    if (!this.hostAllowed(request.headers.host)) { response.writeHead(403).end(); return; }
    const pathname = url.pathname;
    // Everything except the extension handshake needs the per-start secret that only
    // DSH can hand out; loopback alone is not an identity. A remote operator's
    // browser may present it too, which is why this is not loopback-only any more.
    if (!this.authorized(request, url)) {
      const peer = request.socket?.remoteAddress || "unknown";
      // Guessing the per-start secret must cost something: after a handful of misses the
      // peer cools down instead of being answered forever.
      const entry = this.managementFailures.get(peer) || { count: 0, since: Date.now() };
      if (Date.now() - entry.since > THROTTLE_WINDOW_MS) { entry.count = 0; entry.since = Date.now(); }
      entry.count += 1;
      this.managementFailures.set(peer, entry);
      if (this.managementFailures.size > 200) this.managementFailures.delete(this.managementFailures.keys().next().value);
      if (entry.count > THROTTLE_LIMIT) { response.writeHead(429, { "Retry-After": "60" }).end(); return; }
      if (pathname === "/manage" || pathname === "/setup" || pathname === "/extension.zip") {
        response.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(deniedPage());
        return;
      }
      response.writeHead(404).end(); return;
    }
    this.managementFailures.delete(request.socket?.remoteAddress || "unknown");
    if (pathname === "/manage/api" && request.method === "POST") return this.handleManagement(request, response);
    if (request.method === "POST" && pathname === "/setup/pair") return this.handlePairPost(request, response);
    if (request.method === "POST" && pathname === "/setup/default") return this.handleDefaultPost(request, response);
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    if (pathname === "/manage") {
      const { html, nonce } = managementPage();
      // The key never appears in the page body any more: the page authenticates
      // with this HttpOnly cookie, so a local process cannot read the key back by
      // fetching the management page.
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Set-Cookie": `dsh_manage=${this.manageSecret}; HttpOnly; SameSite=Strict; Path=/${request.socket?.encrypted ? "; Secure" : ""}`,
        "Content-Security-Policy": `default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'` });
      response.end(html); return;
    }
    if (pathname === "/ca.crt" && this.tlsActive) {
      // The trust anchor for the self-signed leaf. It is public by nature, but keep
      // it behind the same gate so only the operator can fetch it conveniently.
      response.writeHead(200, { "Content-Type": "application/x-x509-ca-cert", "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="dsh-doyourweb-remote-ca.crt"',
        "Content-Length": this.ca.caDer.length });
      response.end(this.ca.caDer);
      return;
    }
    if (pathname === "/extension.zip") {
      // Hand the generated, already-paired extension to the user's browser. Local
      // only: the file carries the pairing token.
      const key = new URL(request.url, "http://127.0.0.1").searchParams.get("p") ?? "";
      const build = (this.extensionBuilds || []).find(entry => entry.key === key);
      if (!build) { response.writeHead(404).end(); return; }
      try {
        const bytes = await readFile(build.zip);
        response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": bytes.length, "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="dsh-doyourweb-remote-${key}.zip"` });
        response.end(bytes);
      } catch { response.writeHead(404).end(); }
      return;
    }
    if (pathname !== "/setup") { response.writeHead(404).end(); return; }
    // The CSP nonce is minted per response: the only script the page may run is the
    // one behind the copy buttons, because a browser refuses web-page navigation to
    // `chrome://`/`edge://`, so opening the extension manager stays a user action.
    const nonce = randomBytes(16).toString("base64");
    // The form posts back with this cookie, so the PIN endpoint needs no key field.
    // Render before committing the status line: a template error must surface as 500, not
    // as an empty 200 that leaves the operator staring at a blank page.
    const html = this.setupPage(nonce);
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Set-Cookie": `dsh_manage=${this.manageSecret}; HttpOnly; SameSite=Strict; Path=/${request.socket?.encrypted ? "; Secure" : ""}`,
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'` });
    response.end(html);
  }

  handleManagement(request, response) {
    const origins = new Set([`http://127.0.0.1:${this.port}`, this.publicOrigin()]);
    const cookie = /(?:^|;\s*)dsh_manage=([0-9a-f]{32,})/.exec(request.headers.cookie || "")?.[1];
    if (!sameSecret(request.headers["x-dsh-key"] ?? cookie, this.manageSecret)
      || (request.headers.origin && !origins.has(request.headers.origin))
      || (request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin")
      || request.headers["content-type"]?.split(";")[0] !== "application/json") { response.writeHead(403).end(); return; }
    let body = "", oversized = false;
    request.on("data", chunk => { body += chunk; if (Buffer.byteLength(body) > 65536) { oversized = true; response.writeHead(413).end(); request.destroy(); } });
    request.on("end", async () => {
      if (oversized) return;
      try {
        if (!this.management) throw new Error("Management service is not ready");
        const result = await this.management(JSON.parse(body));
        response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(result));
      } catch (error) {
        if (!response.headersSent) response.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ error: error.message }));
      }
    });
  }

  setupPage(nonce) {
    const pending = this.pairings.list();
    // The PIN is never rendered here; the user copies it from the extension badge.
    const requests = pending.length ? `<form class="requests" method="post" action="/setup/pair">
      <label for="pin">扩展图标上的 4 位验证码</label>
      <input id="pin" name="pin" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{4}" maxlength="4" required
        style="width:104px;font:600 18px/1.4 ui-monospace,monospace;letter-spacing:3px;padding:6px 8px;text-align:center;border:1px solid #ccd9d0;border-radius:8px">
      <button name="action" value="allow">&#20801;&#35768;</button></form>
      <p class="hint">有 ${pending.length} 条待确认请求。只输入你自己浏览器图标上显示的数字。</p>` : "";
    const copy = (label, value) => `<button type="button" class="copy" data-copy="${escapeHtml(value)}">${label}</button>`;
    const connected = this.profiles.size > 0;
    // The generated copies are the primary path: endpoint and token are already
    // inside, so loading the folder is the whole setup. The template folder plus a
    // pairing PIN remains as the fallback for a hand-copied installation.
    const builds = this.extensionBuilds || [];
    const downloads = builds.map(build => `<a href="/extension.zip?p=${encodeURIComponent(build.key)}" download>&#19979;&#36733; ${escapeHtml(build.label)}</a>`).join("");
    const install = `<div class="step"><span class="number">1</span><div><h2>&#23433;&#35013;&#27983;&#35272;&#22120;&#25193;&#23637;</h2>
      ${builds.length ? `<p>&#19979;&#36733;&#19982;&#26412;&#26426;&#37197;&#32622;&#21305;&#37197;&#30340;&#25193;&#23637;&#65292;&#35299;&#21387;&#21518;&#29992;&#12300;&#21152;&#36733;&#35299;&#21387;&#30340;&#25193;&#23637;&#12301;&#36873;&#20013;&#35813;&#30446;&#24405;&#21363;&#21487;&#65292;&#22320;&#22336;&#21644;&#37197;&#23545;&#20196;&#29260;&#24050;&#20869;&#32622;&#12290;</p><div class="actions">${downloads}</div><div class="path"><code>${escapeHtml(builds[0].dir)}</code>${copy("&#22797;&#21046;&#25193;&#23637;&#30446;&#24405;&#36335;&#24452;", builds[0].dir)}</div>`
        : `<p class="hint">&#25193;&#23637;&#23578;&#26410;&#29983;&#25104;&#65306;${escapeHtml(this.extensionBuildError || "&#37325;&#21551;&#25554;&#20214;&#21518;&#20250;&#29983;&#25104;")}</p>`}
      <details><summary>&#25163;&#21160;&#26041;&#24335;&#65288;&#27169;&#26495;&#30446;&#24405; + &#37197;&#23545;&#30721;&#65289;</summary><p>&#20063;&#21487;&#20197;&#30452;&#25509;&#21152;&#36733;&#20179;&#24211;&#37324;&#30340;&#27169;&#26495;&#30446;&#24405;&#65292;&#20877;&#25353;&#31532; 2 &#27493;&#36755;&#20837;&#25193;&#23637;&#22270;&#26631;&#19978;&#30340; 4 &#20301;&#39564;&#35777;&#30721;&#12290;</p><div class="path"><code>${escapeHtml(this.extensionPath)}</code>${copy("&#22797;&#21046;&#27169;&#26495;&#30446;&#24405;&#36335;&#24452;", this.extensionPath)}</div></details>
      <p class="hint">&#19979;&#36733;&#21518;&#22312; <code>edge://extensions</code> / <code>chrome://extensions</code> &#25171;&#24320;&#24320;&#21457;&#32773;&#27169;&#24335;&#65307;zip &#38656;&#35201;&#20808;&#35299;&#21387;&#12290;&#30446;&#24405;&#37324;&#24102;&#30528;&#37197;&#23545;&#20196;&#29260;&#65292;&#31561;&#21516;&#20110;&#23494;&#30721;&#65292;&#19981;&#35201;&#22806;&#20256;&#12290;</p></div></div>`;
    const body = `<main><header><div class="mark">↗</div><div><p class="eyebrow">DSH / BROWSER</p><h1>连接你的浏览器</h1></div><span class="badge ${connected ? "online" : ""}">${connected ? "已连接" : pending.length ? "待确认" : "等待连接"}</span></header>
      <p class="intro">让聊天接着你的网页工作。保留登录状态，在对话中用 @ 选择页面。</p>
      ${this.tlsActive ? this.certificateNotice() : ""}
      ${this.connectionsSection()}
    ${this.remoteChecklist()}
      ${connected ? `<section class="success"><h2>连接已就绪</h2><p>回到 DSH，在输入框键入 <kbd>@</kbd>，选择需要使用的标签页。</p><p class="hint">已连接 ${this.profiles.size} 个浏览器配置。需要标注页面时，打开扩展并点击「批注当前页面」。</p></section><details><summary>连接另一个浏览器</summary>${install}</details>` : `<section class="card">${pending.length ? `<details><summary>扩展已发来请求 · 查看安装步骤</summary>${install}</details>` : install}</section>`}
      ${!connected || requests ? `<section class="card step"><span class="number">2</span><div><h2>输入验证码，确认连接</h2><p>扩展图标上的 4 位数字就是配对码，输入后点击允许。</p>${requests || `<div class="waiting"><span class="dot"></span>等待扩展发来请求…</div><p class="hint">加载扩展后配对请求会自动出现。</p>`}</div></section>` : ""}
      <details class="help"><summary>连接帮助、本地 HTML 与远程浏览器</summary><p>浏览器限制网页直接打开扩展管理页，请复制地址后粘贴到地址栏。</p><p>如果扩展显示 OFF，请打开扩展弹窗，检查连接开关，并在「连接设置」将端口设为 <code>${this.port}</code>。</p><p>本地 HTML：在扩展详情中开启「允许访问文件网址」，再用 @ 选择已打开的文件标签页。</p><p>远程浏览器：在「应用管理」页复制配对令牌，填到另一台电脑扩展的「连接设置」里（协议 ws 或 wss、主机、端口一致）。远程浏览器只能使用令牌连接，不能在本页配对。</p><p>扩展只连接 DSH 指定的地址，不读取 Cookie；只有在对话中引用的页面才允许操作。</p></details>
      <footer><span>DSH DoYourWeb · 本机连接</span><a href="/setup">刷新状态</a></footer></main>`;
    const script = `
      for (const button of document.querySelectorAll(".copy")) button.addEventListener("click", async () => {
        const value = button.dataset.copy;
        try { await navigator.clipboard.writeText(value); } catch {
          const field = document.createElement("textarea");
          field.value = value;
          document.body.append(field);
          field.select();
          document.execCommand("copy");
          field.remove();
        }
        const label = button.textContent;
        button.textContent = "\\u5df2\\u590d\\u5236";
        setTimeout(() => { button.textContent = label; }, 1500);
      });`;
    // Poll only while nothing is pending: a reload would fight the approve buttons.
    const refresh = pending.length || connected ? "" : `<meta http-equiv="refresh" content="3">`;
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh}<title>DSH DoYourWeb</title><style>
      *{box-sizing:border-box}body{margin:0;padding:48px 20px;font:14px/1.7 system-ui,"Microsoft YaHei",sans-serif;color:#253b38;background:#f2f5f3}main{max-width:780px;margin:auto}header{display:flex;align-items:center;gap:16px}.mark{width:48px;height:48px;display:grid;place-items:center;border-radius:14px;background:#1a6955;color:white;font-size:29px}.eyebrow{font-size:11px;letter-spacing:2px;color:#607d74;margin:0}h1{font-size:27px;letter-spacing:-.7px;margin:0}h2{font-size:17px;margin:0 0 6px}p{margin:6px 0 12px}.intro{margin:22px 0 28px;color:#596e68}.badge{margin-left:auto;white-space:nowrap;border:1px solid #d4ded9;padding:4px 11px;border-radius:20px;font-size:12px;color:#687a73}.online{background:#e0efe6;color:#176345;border-color:#c2ddcf}.card,.success{padding:24px;margin:16px 0;background:white;border:1px solid #dce5df;border-radius:16px;box-shadow:0 3px 12px #183c2605}.success{background:#e8f3ed;border-color:#bdd8c9}.step{display:flex;gap:16px}.step>div{min-width:0;flex:1}.number{flex-shrink:0;width:27px;height:27px;background:#eaf1ed;color:#36715c;border-radius:8px;text-align:center;font-weight:600}.actions{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0}.path{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#f5f7f5;border:1px solid #e5eae6;border-radius:9px}.path code{flex:1;min-width:0;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,monospace}button{border:1px solid #d3ded6;background:white;color:#295b49;padding:8px 12px;border-radius:8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}button:hover{background:#edf4ef;border-color:#9fbcaa}button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid #78b6a0;outline-offset:3px}.hint{color:#697b73;font-size:12px;margin-top:10px}ul{padding:0;list-style:none}.requests li{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:14px 16px;background:#f5f8f5;border-radius:10px;margin:10px 0}.requests strong{font:600 20px ui-monospace,monospace;letter-spacing:2px}form{display:flex;gap:8px}button[value=allow]{background:#1b7156;color:white;border-color:#1b7156}button[value=deny]{color:#6a756d}.waiting{display:flex;align-items:center;gap:8px;padding:12px;background:#f6f8f6;border-radius:8px;color:#697b73}.dot{width:7px;height:7px;background:#9caf9d;border-radius:50%}details{color:#5e756a}details .step{margin-top:18px}summary{cursor:pointer}.help{padding:14px 4px}.help p{font-size:13px;margin:12px 0}footer{display:flex;justify-content:space-between;border-top:1px solid #dbe3dd;margin-top:22px;padding-top:16px;font-size:12px;color:#7c8c82}a{color:#356f57}kbd{border:1px solid #b8d0c3;border-radius:5px;padding:1px 6px;background:white}@media(max-width:520px){body{padding:24px 14px}h1{font-size:22px}.mark{display:none}.card,.success{padding:18px}.path{flex-direction:column;align-items:stretch}.step{gap:10px}.badge{font-size:11px}footer{gap:12px}}
      </style><body>${body}<script nonce="${nonce}">${script}</script></body></html>`;
  }

  /** Record which connected browser browser_open should prefer. Loopback and same-origin only. */
  handleDefaultPost(request, response) {
    if (!BrowserBridge.loopback(request)) { response.writeHead(403).end(); return; }
    const sameOrigin = !request.headers["sec-fetch-site"] || request.headers["sec-fetch-site"] === "same-origin";
    if (!sameOrigin) { response.writeHead(403).end(); return; }
    let body = "";
    request.on("data", chunk => { body += chunk; if (body.length > 4096) request.destroy(); });
    request.on("end", () => {
      const sourceId = new URLSearchParams(body).get("sourceId") ?? "";
      this.setDefaultBrowser(sourceId)
        .then(() => { response.writeHead(303, { Location: "/setup", "Cache-Control": "no-store" }).end(); })
        .catch(error => this.failRequest(response, error));
    });
  }

  handlePairPost(request, response) {
    // Loopback only (enforced in handleHttp) and same-origin only: a page on
    // another origin cannot post here. The PIN is the human factor, and it is
    // compared against the badge code the extension was given — never against
    // anything this page renders.
    if (!BrowserBridge.loopback(request)) { response.writeHead(403).end(); return; }
    const sameOrigin = !request.headers["sec-fetch-site"] || request.headers["sec-fetch-site"] === "same-origin";
    if (!sameOrigin) { response.writeHead(403).end(); return; }
    let body = "";
    request.on("data", chunk => { body += chunk; if (body.length > 4096) request.destroy(); });
    request.on("end", () => {
      const fields = new URLSearchParams(body);
      if (fields.get("action") === "deny") {
        // Denial grants nothing, so an id is enough; it lets a user drop a request
        // they did not start without waiting for the two-minute expiry.
        this.pairings.take(fields.get("id") ?? "")?.socket.close(1000, "Pairing denied");
        response.writeHead(303, { Location: "/setup", "Cache-Control": "no-store" }).end();
        return;
      }
      const entry = this.pairings.match(fields.get("pin"));
      if (!entry) {
        this.pairingFailures += 1;
        // A wrong PIN is the signature of a local brute force; drop every pending
        // request and make each browser ask again.
        if (this.pairingFailures >= 5) { this.pairingFailures = 0; this.pairings.clear("Too many pairing attempts"); }
        response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
          .end("配对码不正确。请核对扩展图标上的 4 位数字后重试。");
        return;
      }
      this.pairingFailures = 0;
      this.approvePairing(entry.id);
      response.writeHead(303, { Location: "/setup", "Cache-Control": "no-store" }).end();
    });
  }

  acceptExtension(ws) {
    // Any message from the extension resets the idle clock; the sweeper reaps silence.
    ws.lastSeen = Date.now();
    ws.connectedAt = Date.now();
    ws.remote = ws.upgrade?.remote || "";
    ws.ua = ws.upgrade?.ua || "";
    ws.tabCount = 0;
    this.connections.add(ws);
    ws.on("close", () => { this.connections.delete(ws); this.publishConnections(); });
    this.publishConnections();
    let profile;
    ws.on("error", () => {});
    ws.on("message", raw => {
      ws.lastSeen = Date.now();
      try {
        const data = JSON.parse(raw.toString());
        if (data.method === "dsh.inventory") {
          const info = data.params;
          if (!/^[a-z0-9-]{1,80}$/i.test(info.profile) || !Array.isArray(info.tabs)
            || (info.browserSession !== undefined && !/^[a-z0-9-]{1,80}$/i.test(info.browserSession))) {
            throw new Error("Invalid inventory");
          }
          if (profile && (info.profile !== profile.sourceId || info.browserSession !== profile.sessionId)) {
            throw new Error("Profile identity changed");
          }
          if (!profile) {
            // A persisted profile does not identify a browser lifetime: Chrome can
            // reuse tab IDs after restart. Legacy clients get a connection-only ID.
            const id = info.browserSession ?? randomUUID();
            if (this.profiles.has(id) && this.profiles.get(id).sourceId !== info.profile) {
              throw new Error("Browser session identity collision");
            }
            for (const old of this.profiles.values()) {
              if (old.sourceId === info.profile) {
                this.profiles.delete(old.id);
                // A suspended worker never answers a close handshake, so a graceful close
                // would keep the socket around; the replacement owns this browser now.
                old.ws.terminate?.();
              }
            }
            profile = { id, sourceId: info.profile, sessionId: info.browserSession,
              ws, tabs: new Map(), browser: info.browser === "Edge" ? "Edge" : "Chrome" };
            this.profiles.set(profile.id, profile);
          }
          profile.tabs = new Map(info.tabs.filter(tab => Number.isSafeInteger(tab.id) && !tab.incognito && canControl(tab.url))
            .map(tab => [tab.id, { ...tab, ref: tabRef(profile.id, tab.id), browser: profile.browser,
              favicon: typeof tab.favicon === "string" && tab.favicon.length <= 12000
                && /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(tab.favicon) ? tab.favicon : undefined,
            }]));
          ws.sourceProfile = profile;
          ws.tabCount = profile.tabs.size;
          this.publishConnections();
          for (const relay of [...this.relays.values()]) {
            if (relay.profile === profile && !profile.tabs.has(relay.tabId)) void this.dropRelay(relay);
          }
        } else if (profile && data.method === "dsh.annotation.start") {
          const selected = profile.tabs.get(data.params?.tabId);
          if (selected) this.emit("annotation", selected.ref);
        } else if (data.method === "dsh.diagnostic" && profile) {
          // Extension-reported stages only; ids that are not pending are ignored.
          const pending = this.pending.get(data.params?.id);
          if (pending?.ws === ws && ["extension_receive", "api_settle", "extension_response"].includes(data.params.phase)) {
            this.diagnostics.record({ id: data.params.id, method: pending.method, phase: data.params.phase,
              elapsedMs: Date.now() - pending.started, extensionVersion: data.params.version });
          }
        } else if (data.id && this.pending.has(data.id)) {
          const pending = this.pending.get(data.id);
          if (pending.ws !== ws) throw new Error("Wrong connection for response");
          this.pending.delete(data.id); clearTimeout(pending.timer);
          this.diagnostics.record({ id: data.id, method: pending.method, phase: "host_response",
            elapsedMs: Date.now() - pending.started, error: data.error });
          data.error ? pending.reject(new Error(data.error)) : pending.resolve(data.result);
        } else if (profile && data.method === "chrome.debugger.onEvent") {
          const [source, method, params] = data.params;
          this.emit("debuggerEvent", profile, source, method, params);
          for (const relay of this.relays.values()) {
            if (relay.profile === profile && relay.tabId === source.tabId) relay.model.onDebuggerEvent(source, method, params);
          }
        } else if (profile && data.method === "chrome.debugger.onDetach") {
          for (const relay of [...this.relays.values()]) {
            if (relay.profile === profile && relay.tabId === data.params[0].tabId) this.dropRelay(relay);
          }
        } else if (data.method === "dsh.ping") ws.send(JSON.stringify({ method: "dsh.pong" }));
      } catch { ws.close(1003, "Invalid bridge message"); }
    });
    ws.on("close", () => {
      if (profile && this.profiles.get(profile.id) === profile) this.profiles.delete(profile.id);
      for (const [id, pending] of this.pending) {
        if (pending.ws === ws) {
          this.diagnostics.record({ id, method: pending.method, phase: "disconnect", elapsedMs: Date.now() - pending.started, error: "disconnected" });
          this.pending.delete(id); clearTimeout(pending.timer); pending.reject(new Error("Browser extension disconnected"));
        }
      }
      for (const relay of [...this.relays.values()]) if (relay.profile === profile) this.dropRelay(relay);
    });
  }

  request(profile, method, params) {
    if (profile.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Browser extension disconnected"));
    const id = ++this.sequence;
    const started = Date.now();
    const command = method === "chrome.debugger.sendCommand" ? params[1] : method;
    this.diagnostics.record({ id, method: command, phase: "host_send" });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.diagnostics.record({ id, method: command, phase: "timeout", elapsedMs: Date.now() - started, error: "timeout" });
        reject(new Error(`Browser command timed out: ${command} (request ${id})`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer, ws: profile.ws, method: command, started });
      profile.ws.send(JSON.stringify({ id, method, params, diagnostics: this.diagnostics.enabled }));
    });
  }

  list(query = "") {
    const needle = query.toLowerCase().trim();
    return [...this.profiles.values()].flatMap(profile => [...profile.tabs.values()])
      .filter(tab => !needle || `${tab.title} ${tab.url} ${tab.browser}`.toLowerCase().includes(needle))
      .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0)).slice(0, 50);
  }

  resolve(ref) {
    const { profile: id, tabId } = parseRef(ref);
    const profile = this.profiles.get(id);
    if (!profile) throw new Error("Browser extension is offline or its browser session ended. The old reference belongs to a browser session that has since ended; open a fresh tab with browser_open and use its reference, or have the user select the tab with @ again.");
    const tab = profile.tabs.get(tabId);
    if (!tab) throw new Error("Referenced browser tab is closed or unsupported. Open a fresh tab with browser_open and use its reference instead, or have the user select the tab with @ again.");
    return { profile, tab, tabId };
  }

  /** Which connected browser browser_open should prefer, as recorded on the setup page. */
  get defaultBrowser() {
    const sourceId = this.preferences?.defaultBrowser?.profileId;
    if (!sourceId) return undefined;
    return [...this.profiles.values()].find(profile => profile.sourceId === sourceId);
  }

  /** Remember the browser chosen on the setup page. An id that is not connected is refused. */
  async setDefaultBrowser(sourceId) {
    const profile = [...this.profiles.values()].find(item => item.sourceId === sourceId);
    if (!profile) throw new Error("That browser is not connected any more; refresh the page and pick again");
    this.preferences = { ...this.preferences, defaultBrowser: {
      profileId: profile.sourceId, browser: profile.browser, savedAt: new Date().toISOString() } };
    if (this.preferencesFile) {
      const snapshot = `${JSON.stringify(this.preferences, null, 2)}\n`;
      this.preferencesWrite = (this.preferencesWrite || Promise.resolve()).then(async () => {
        await mkdir(this.home, { recursive: true });
        await writeFile(this.preferencesFile, snapshot, { mode: 0o600 });
      }).catch(() => {});
      await this.preferencesWrite;
    }
    this.publishConnections?.();
  }

  /**
   * Open a new tab through the paired extension and wait until the inventory publishes
   * it, so the returned reference resolves immediately. Only http(s) is accepted: a
   * privileged URL would hand this bridge a page it must never control.
   */
  async openTab(ref, url, { active = false, timeoutMs = 15000 } = {}) {
    const target = String(url ?? "").trim();
    let parsed;
    try { parsed = new URL(target); } catch { throw new Error("browser_open needs an absolute http(s) URL"); }
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("browser_open only opens http(s) URLs");
    let profile;
    let defaultUsed = false;
    let defaultMissing = false;
    if (ref) ({ profile } = this.resolve(ref));
    else {
      const connected = [...this.profiles.values()];
      if (!connected.length) throw new Error("No browser is connected. Start the DSH browser extension in the browser you want to use.");
      // The browser picked on the setup page wins. A configured default that is offline must not
      // dead-end the action, so fall back to the freshest connection and report what happened.
      const preferred = this.defaultBrowser;
      defaultMissing = Boolean(this.preferences?.defaultBrowser?.profileId) && !preferred;
      if (preferred) { profile = preferred; defaultUsed = true; }
      // Reconnects can leave the previous profile registered for a moment; the freshest
      // connection is the browser the user is actually working in.
      else [profile] = connected.sort((a, b) => (b.ws?.lastSeen || 0) - (a.ws?.lastSeen || 0));
    }
    if (profile.ws?.readyState !== WebSocket.OPEN) throw new Error("Browser extension disconnected");
    const created = await this.request(profile, "dsh.openTab", [{}, { url: parsed.href, active: active === true }]);
    const tabId = created?.tabId;
    if (!Number.isSafeInteger(tabId)) throw new Error("The browser extension did not report the new tab");
    const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 15000);
    while (Date.now() < deadline) {
      const tab = profile.tabs?.get(tabId);
      if (tab) return { ref: tab.ref, tab, defaultUsed, defaultMissing };
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("The new tab opened but the extension did not publish it in time; it may be a page the extension cannot expose");
  }

  /**
   * Close one tab through the paired extension and wait for the inventory to drop it.
   * Resolving the reference directly (instead of {@link resolve}) keeps a tab that is
   * already gone an idempotent success rather than an error.
   */
  async closeTab(ref, { timeoutMs = 5000 } = {}) {
    const { profile: id, tabId } = parseRef(ref);
    const profile = this.profiles.get(id);
    if (!profile) throw new Error("Browser extension is offline or its browser session ended. Open /browser to connect again. Once it is connected, open a fresh tab with browser_open, or have the user select the tab with @ again.");
    if (profile.ws?.readyState !== WebSocket.OPEN) throw new Error("Browser extension disconnected");
    const tab = profile.tabs?.get(tabId);
    const relay = [...this.relays.values()].find(entry => entry.profile === profile && entry.tabId === tabId);
    if (relay) await this.dropRelay(relay).catch(() => {});
    await this.request(profile, "dsh.closeTab", [{ tabId }, { tabId }]);
    const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 5000);
    while (Date.now() < deadline && profile.tabs?.has(tabId)) await new Promise(resolve => setTimeout(resolve, 50));
    return { ref, tabId, title: tab?.title || "", url: tab?.url || "", closed: true };
  }

  async page(ref) {
    await this.detachments.get(ref);
    const { profile, tab, tabId } = this.resolve(ref);
    const existing = [...this.relays.values()].find(relay => relay.profile === profile && relay.tabId === tabId);
    if (existing) { clearTimeout(existing.idleTimer); return existing.ready; }
    const pathname = `/cdp/${randomUUID()}`;
    const model = new BrowserModel((method, params) => this.request(profile, method, params));
    model.onTabCreated(tab);
    const relay = { pathname, ref, profile, tabId, model };
    this.relays.set(pathname, relay);
    const connectionId = `connect-${++this.sequence}`, started = Date.now();
    this.diagnostics.record({ id: connectionId, method: "connectOverCDP", phase: "connect_start" });
    relay.ready = chromium.connectOverCDP(`ws://127.0.0.1:${this.port}${pathname}`, {
      // isLocal promises Playwright that the browser shares this host's filesystem, so it sends
      // upload paths in DOM.setFileInputFiles. Only a loopback extension qualifies; a remote
      // browser would resolve that path on its own machine. Without it Playwright reads the
      // file here and sends its bytes as a payload instead.
      isLocal: sharesFilesystem(profile.ws?.remote),
      headers: { Authorization: `Bearer ${this.settings.token}` }, timeout: 15000,
    }).then(async browser => {
      relay.browser = browser;
      browser.on("disconnected", () => this.dropRelay(relay));
      const page = browser.contexts()[0]?.pages()[0];
      if (!page) throw new Error("Browser did not expose the referenced tab");
      page.setDefaultTimeout(8000);
      page.setDefaultNavigationTimeout(12000);
      await this.decoratePage?.(ref, page);
      this.diagnostics.record({ id: connectionId, method: "connectOverCDP", phase: "connect_ready", elapsedMs: Date.now() - started });
      return page;
    }).catch(error => {
      this.diagnostics.record({ id: connectionId, method: "connectOverCDP", phase: "connect_failed", elapsedMs: Date.now() - started, error });
      this.dropRelay(relay); throw error;
    });
    return relay.ready;
  }

  cdp(ref) {
    const { profile, tabId } = this.resolve(ref);
    const session = new EventEmitter();
    const receive = (owner, source, method, params) => {
      if (owner === profile && source.tabId === tabId && !source.sessionId) session.emit(method, params);
    };
    this.on("debuggerEvent", receive);
    session.send = (method, params) => this.request(profile, "chrome.debugger.sendCommand", [{ tabId }, method, params]);
    session.detach = async () => { this.off("debuggerEvent", receive); };
    return session;
  }

  acceptCDP(relay, ws) {
    relay.ws = ws;
    ws.on("error", () => {});
    const send = message => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
    relay.model.connectOverCDP(send);
    ws.on("message", async raw => {
      let message;
      try { message = JSON.parse(raw.toString()); }
      catch { return this.dropRelay(relay); }
      // A CDP command without a numeric id can never be answered; dropping the
      // relay surfaces one protocol violation instead of hanging the caller.
      if (!Number.isSafeInteger(message?.id)) return this.dropRelay(relay);
      try {
        const result = await relay.model.command(message.method, message.params, message.sessionId);
        send({ id: message.id, sessionId: message.sessionId, result });
      } catch (error) { send({ id: message.id, sessionId: message.sessionId, error: { message: error.message } }); }
    });
    ws.on("close", () => this.dropRelay(relay));
  }

  dropRelay(relay, reason = "detached") {
    if (!this.relays.delete(relay.pathname)) return this.detachments.get(relay.ref);
    clearTimeout(relay.idleTimer);
    this.emit("release", relay.ref, reason);
    const cleanup = (async () => {
      try { await this.beforeRelease?.(relay.ref); } catch { /* Detach must finish even if a page has already gone away. */ }
      relay.ws?.close();
      const closing = relay.browser?.close().catch(() => {});
      const detached = relay.profile.ws.readyState === WebSocket.OPEN
        ? this.request(relay.profile, "chrome.debugger.detach", [{ tabId: relay.tabId }]).catch(() => {}) : undefined;
      await Promise.all([closing, detached]);
    })().finally(() => {
      if (this.detachments.get(relay.ref) === cleanup) this.detachments.delete(relay.ref);
    });
    this.detachments.set(relay.ref, cleanup);
    return cleanup;
  }

  release(ref) {
    const relay = [...this.relays.values()].find(relay => relay.ref === ref);
    if (!relay) return;
    clearTimeout(relay.idleTimer);
    relay.idleTimer = setTimeout(() => void this.dropRelay(relay, "idle"), this.idleTimeoutMs);
    relay.idleTimer.unref();
  }

  async focus(ref) {
    const { profile, tabId } = this.resolve(ref);
    await this.request(profile, "dsh.focus", [tabId]);
  }

  /** A readable summary of every live extension connection. */
  describeConnections() {
    const now = Date.now();
    return [...this.connections]
      .sort((a, b) => (a.connectedAt || 0) - (b.connectedAt || 0))
      .map(socket => {
        const known = socket.sourceProfile;
        return {
          browser: known?.browser || (socket.ua.includes("Edg/") ? "Edge" : socket.ua.includes("Chrome/") ? "Chrome" : "unknown"),
          version: socket.ua.match(/Edg\/([0-9.]+)/)?.[1] || socket.ua.match(/Chrome\/([0-9.]+)/)?.[1] || "",
          profile: known?.sourceId ? known.sourceId.slice(0, 8) : "",
          session: known?.sessionId ? known.sessionId.slice(0, 8) : "",
          tabs: socket.tabCount || 0,
          connectedSeconds: Math.round((now - (socket.connectedAt || now)) / 1000),
          idleSeconds: Math.round((now - (socket.lastSeen || socket.connectedAt || now)) / 1000),
          remote: socket.remote || "",
          sourceId: known?.sourceId || "",
          isDefault: Boolean(known?.sourceId) && known.sourceId === this.preferences?.defaultBrowser?.profileId,
        };
      });
  }

  /** Persist that summary so it can be inspected without the per-start management secret. */
  publishConnections() {
    if (!this.connectionsFile || this.closing) return;
    const payload = `${JSON.stringify({ updated: new Date().toISOString(), connections: this.describeConnections() }, null, 2)}\n`;
    this.connectionWrites = this.connectionWrites.then(async () => {
      const temporary = `${this.connectionsFile}.${process.pid}.tmp`;
      try {
        await mkdir(path.dirname(this.connectionsFile), { recursive: true });
        await writeFile(temporary, payload, { mode: 0o600 });
        await rename(temporary, this.connectionsFile);
      } catch { /* diagnostics only: never fail a connection over a snapshot */ }
    });
    return this.connectionWrites;
  }

  /**
   * The trust-anchor notice for the setup page. It is only rendered when TLS is active,
   * which is why a missing definition stayed invisible until someone opened /setup over
   * https: the render then threw inside the request handler and took the whole host down.
   */
  certificateNotice() {
    if (!this.tlsActive) return "";
    const ca = this.ca?.caDer?.length ? '<a href="/ca.crt" download>下载 CA 证书（.crt）</a>' : "CA 证书尚未生成";
    return `<section class="card"><h2>远程连接需要安装一次证书</h2>
      <p>访问地址是 <code>https</code>，而证书由本插件自签。在被控电脑上${ca}，双击它，选「安装证书 → 本地计算机 → 受信任的根证书颁发机构」。</p>
      <p class="hint">只需做一次。装好后浏览器扩展的 wss 连接才会被信任；同一台机器上的 <code>ws://127.0.0.1</code> 连接不需要证书。</p></section>`;
  }

  /** Answer a failed request without letting the error reach the event loop. */
  failRequest(request, response, error) {
    this.diagnostics?.record?.({ phase: "http-handler", error: error?.code || error?.name || "error" });
    try {
      if (response.headersSent) { response.end(); return; }
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
        .end(`页面渲染失败：${error?.message || error}\n\n这不会影响 DSH 本体，请把这段反馈给插件作者。\n`);
    } catch { /* socket already gone */ }
  }

  /** The connected-browser table shown on the setup page. */
  connectionsSection() {
    const rows = this.describeConnections();
    if (!rows.length) return "";
    const chooser = row => row.isDefault
      ? '<span class="badge online">默认</span>'
      : `<form method="post" action="/setup/default" style="margin:0"><input type="hidden" name="sourceId" value="${escapeHtml(row.sourceId || "")}"><button type="submit">设为默认</button></form>`;
    const cells = rows.map((row, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(row.browser)}${row.version ? ` ${escapeHtml(row.version)}` : ""}</td>
      <td><code>${escapeHtml(row.profile || "?")}</code></td><td>${row.tabs}</td><td>${row.connectedSeconds}s</td><td>${row.idleSeconds}s</td><td>${escapeHtml(row.remote)}</td><td>${chooser(row)}</td></tr>`).join("");
    return `<section class="card"><h2>已连接的浏览器（${rows.length}）</h2>
      <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr><th>#</th><th>浏览器</th><th>配置</th><th>标签</th><th>连接时长</th><th>静默</th><th>来源</th><th>默认</th></tr></thead><tbody>${cells}</tbody></table>
      ${rows.length > 1 ? `<p class="hint">多个浏览器同时在线时，<code>browser_open</code> 会打开在标为「默认」的那台里；也可以给它传 <code>tab</code> 精确指定。未设置默认时按最近活跃选择。</p>` : ""}
      ${rows.length > 1 && !rows.some(row => row.isDefault) ? `<p class="hint">建议先选一台默认浏览器，避免新建标签页落到不确定的浏览器里。</p>` : ""}</section>`;
  }

  /**
   * The remote-readiness checklist. Every row reports something the operator can act on,
   * and the last row is the only real proof: a browser actually connected. It exists because
   * the usual failure mode is "扩展显示离线" with no hint which of the four pieces is wrong.
   */
  remoteChecklist() {
    const rows = [];
    const row = (ok, label, detail) => rows.push({ ok, label, detail });
    const publicHost = (() => {
      if (!this.publicUrl) return undefined;
      try { return new URL(this.publicUrl.includes("://") ? this.publicUrl : `https://${this.publicUrl}`).hostname.toLowerCase(); }
      catch { return undefined; }
    })();

    const loopbackOnly = this.localBind() && !this.publicUrl && !this.tlsActive;
    if (loopbackOnly) {
      row(true, "本机模式", "只监听回环，扩展走 ws://127.0.0.1:" + this.port + "；不需要公网地址、证书或端口映射。");
    } else {
      // 1. 对外地址
      if (!this.publicUrl) {
        row(false, "对外地址", "没有配置 publicUrl：管理页与扩展只能用回环地址 http://127.0.0.1:" + this.port + "，其他电脑访问不到。");
      } else if (!publicHost) {
        row(false, "对外地址", "publicUrl " + escapeHtml(String(this.publicUrl)) + " 无法解析，已被忽略。");
      } else {
        row(true, "对外地址", escapeHtml(this.publicOrigin()) + "（扩展连这份地址）");
      }

      // 2. Host 白名单
      const listed = publicHost && this.hosts.some(entry => (/^(\[[^\]]+\]|[^:]+)/.exec(entry)?.[1] || "").toLowerCase() === publicHost);
      if (publicHost) {
        row(!!listed, "Host 白名单", listed
          ? "已包含 " + escapeHtml(publicHost) + "（当前：" + escapeHtml(this.hosts.join(", ") || "空") + "）"
          : "缺少 publicUrl 的主机名 " + escapeHtml(publicHost) + "；插件会自动补上，但请在配置里写清楚");
      } else {
        row(true, "Host 白名单", escapeHtml(this.hosts.join(", ") || "只有回环"));
      }

      // 3. TLS 与端口映射
      if (!this.tlsActive) {
        row(false, "TLS 与端口映射", "tls 未开启：远程只能用明文的 ws://，建议 tls: true 后重启。");
      } else {
        const dialPort = this.extensionPort || this.tlsPort;
        const publicPort = (() => {
          try { return new URL(this.publicUrl.includes("://") ? this.publicUrl : `https://${this.publicUrl}`).port; }
          catch { return ""; }
        })();
        const inSync = !this.publicUrl || !publicPort || String(publicPort) === String(dialPort);
        row(inSync, "TLS 与端口映射", inSync
          ? "扩展连 " + dialPort + "，本进程监听 " + this.tlsPort + "；NAT 需把外部 " + dialPort + " 映射到这里。"
          : "publicUrl 的端口 " + publicPort + " 与扩展拨号的 " + dialPort + " 不一致，请确认映射方向。");
      }

      // 4. 证书
      const hasCa = !!this.ca?.caDer?.length;
      row(this.tlsActive ? hasCa : true, "证书信任", this.tlsActive
        ? (hasCa ? '自签 CA 已生成，被控机装一次即可：<a href="/ca.crt" download>下载 CA 证书</a>' : "CA 尚未生成")
        : "不需要（没有启用 TLS）");
    }

    // 5. 唯一的实证：有浏览器连上了
    const connected = this.profiles.size;
    row(connected > 0, "实际连通", connected > 0
      ? "已有 " + connected + " 个浏览器连上，可用。"
      : "还没有扩展连上。装好扩展后回到本页刷新，这一行应该在 10 秒内变成绿色。");

    const cells = rows.map(item => `<tr><td style="width:1.6em">${item.ok ? "✅" : "⚠️"}</td>
      <td style="white-space:nowrap">${escapeHtml(item.label)}</td><td>${item.detail}</td></tr>`).join("");
    const pending = rows.filter(item => !item.ok).length;
    return `<section class="card"><h2>远程接入自检${pending ? `（${pending} 项待处理）` : "（全部通过）"}</h2>
      <table style="width:100%;border-collapse:collapse;font-size:13px"><tbody>${cells}</tbody></table>
      <p class="hint">四项都对上还不够，最后一行"实际连通"才是证据；它一直是 ⚠️ 说明扩展没连到这个地址。</p></section>`;
  }

  async close() {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    // Stop writing snapshots, then let any in-flight write land so the caller can
    // remove the data directory without racing us.
    this.closing = true;
    await this.connectionWrites.catch(() => {});
    await this.upgradeWrite?.catch?.(() => {});
    for (const relay of [...this.relays.values()]) this.dropRelay(relay);
    await Promise.all(this.detachments.values());
    for (const client of this.ws?.clients || []) client.close();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("Bridge stopped")); }
    this.pending.clear();
    this.ws?.close();
    if (this.tlsServer?.listening) await new Promise(resolve => { this.tlsServer.close(resolve); this.tlsServer.closeAllConnections(); });
    if (this.server?.listening) await new Promise(resolve => {
      this.server.close(resolve);
      // Management-page fetch connections must not keep plugin unload waiting.
      this.server.closeAllConnections();
    });
  }
}

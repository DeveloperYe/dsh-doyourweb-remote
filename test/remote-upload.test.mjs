import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { BrowserBridge, sharesFilesystem } from "../src/bridge.js";

test("only a loopback extension shares this host's filesystem", () => {
  for (const remote of ["127.0.0.1:5555", "::1:5555", "::ffff:127.0.0.1:5555"]) {
    assert.equal(sharesFilesystem(remote), true, remote);
  }
  for (const remote of ["223.81.192.168:3311", "172.16.0.59:5555", "", undefined]) {
    assert.equal(sharesFilesystem(remote), false, String(remote));
  }
});

test("upload transport follows where the browser actually runs", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "dsh-remote-upload-"));
  const bridge = new BrowserBridge({ home, port: 0 });
  bridge.settings = { token: "test-token" };
  const original = chromium.connectOverCDP;
  const seen = [];
  const page = { setDefaultTimeout() {}, setDefaultNavigationTimeout() {} };
  const browser = { on() {}, async close() {}, contexts: () => [{ pages: () => [page] }] };
  chromium.connectOverCDP = async (url, options) => { seen.push(options); return browser; };
  t.after(async () => {
    chromium.connectOverCDP = original;
    await bridge.close().catch(() => {});
    await rm(home, { recursive: true, force: true });
  });

  const profile = { id: "runtime", sourceId: "source", sessionId: "session", browser: "Edge",
    ws: { readyState: 1, remote: "223.81.192.168:3311" },
    tabs: new Map([
      [7, { id: 7, ref: "dsh-browser://runtime/7", title: "Remote", url: "https://example.test/" }],
      [8, { id: 8, ref: "dsh-browser://runtime/8", title: "Local", url: "https://example.test/" }],
    ]) };
  bridge.profiles.set("runtime", profile);

  // The paired browser is on another machine: Playwright must convert a path on this host
  // into a file payload instead of sending that path for the remote browser to open.
  await bridge.page("dsh-browser://runtime/7");
  assert.equal(seen.at(-1).isLocal, false, "a remote browser must not be treated as collocated");

  profile.ws.remote = "127.0.0.1:5555";
  await bridge.page("dsh-browser://runtime/8");
  assert.equal(seen.at(-1).isLocal, true, "a loopback extension still lets Playwright send paths");
  assert.equal(seen.length, 2);
});

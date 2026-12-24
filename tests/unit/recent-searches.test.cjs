// Recent searches: what is remembered, how the list runs it again, and that the text
// stays out of the synced settings and the logs.
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const KEY = "axotube:recentSearches:v1";
const SEARCH = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false";
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(opts = {}) {
  const store = Object.assign({}, opts.store);
  const sent = [];
  const modals = [];
  const toasts = [];
  const logs = [];
  const log = (...args) => logs.push(args.join(" "));
  function XHR() {}
  XHR.prototype.open = function (method, url) { this.url = url; return "opened"; };
  XHR.prototype.send = function (body) { sent.push([this.url, body]); return "sent"; };
  const fetch = (input, init) => { sent.push([input, init && init.body]); return "fetched"; };
  const window = {
    XMLHttpRequest: XHR,
    fetch,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem(k, v) { if (opts.full) throw new Error("quota"); store[k] = String(v); },
      removeItem(k) { if (opts.locked) throw new Error("locked"); delete store[k]; },
    },
  };
  const ctx = chrome47.createContext({
    window,
    console: { log, info: log, debug: log, warn: log, error: log },
    configRead: () => opts.enabled !== false,
    nativeJSONParse: JSON.parse,
    nativeJSONStringify: JSON.stringify,
    t: (key) => key,
    showToast: (title, text) => toasts.push(text),
    showModal: (header, content, id) => modals.push({ header, items: content, id }),
    overlayPanelItemListRenderer: (items) => items,
    overlayMessageRenderer: (message) => ({ message }),
    buttonItem: (title, icon, commands) => ({ title: title.title, commands }),
  });
  // The Chromium 47 context wraps fetch itself, so compare with what is there now.
  const before = { open: XHR.prototype.open, send: XHR.prototype.send, fetch: window.fetch };
  vm.runInContext(
    read("mods/features/recentSearches.js")
      .replace(BLANK_IMPORT, blank).replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank),
    ctx
  );
  return {
    ctx, window, store, sent, modals, toasts, logs, before,
    list: () => plain(ctx.getRecentSearches()),
    xhr(url, body) {
      const x = new XHR();
      assert.equal(x.open("POST", url), "opened");
      assert.equal(x.send(body), "sent");
    },
    search(query) { this.xhr(SEARCH, JSON.stringify({ context: {}, query })); },
  };
}

test("nothing is hooked until the feature is turned on", () => {
  const env = load();
  const proto = env.window.XMLHttpRequest.prototype;
  assert.equal(proto.open, env.before.open);
  assert.equal(proto.send, env.before.send);
  assert.equal(env.window.fetch, env.before.fetch);
  env.ctx.initRecentSearches();
  assert.notEqual(proto.send, env.before.send);
  assert.notEqual(env.window.fetch, env.before.fetch);
});

test("searches over XHR and fetch are remembered, newest first, and sent unchanged", () => {
  const env = load();
  env.ctx.initRecentSearches();
  env.search("  cats   and dogs ");
  const body = JSON.stringify({ query: "Jazz" });
  assert.equal(env.window.fetch(SEARCH, { body }), "fetched");
  assert.deepEqual(env.list(), ["Jazz", "cats and dogs"]);
  assert.deepEqual(env.sent[1], [SEARCH, body]);
  env.search("CATS and dogs");
  assert.deepEqual(env.list(), ["CATS and dogs", "Jazz"]);
});

test("other requests, further result pages and broken bodies are ignored", () => {
  const env = load();
  env.ctx.initRecentSearches();
  env.xhr(SEARCH, JSON.stringify({ continuation: "abc" }));
  env.xhr(SEARCH, "secret words {");
  env.xhr(SEARCH, undefined);
  env.search("   ");
  env.xhr("https://www.youtube.com/youtubei/v1/browse", JSON.stringify({ query: "x" }));
  env.xhr("https://www.youtube.com/youtubei/v1/search_other", JSON.stringify({ query: "x" }));
  env.window.fetch(SEARCH);
  assert.deepEqual(env.list(), []);
  assert.equal(env.sent.length, 7);
});

test("the list stops at 20 entries and survives damaged or full storage", () => {
  const env = load();
  env.ctx.initRecentSearches();
  for (let i = 0; i < 25; i++) env.search("q" + i);
  assert.equal(env.list().length, 20);
  assert.equal(env.list()[0], "q24");

  assert.deepEqual(load({ store: { [KEY]: "{broken" } }).list(), []);
  assert.deepEqual(load({ store: { [KEY]: '["a",1,null,""]' } }).list(), ["a"]);

  const full = load({ full: true });
  full.ctx.initRecentSearches();
  full.search("cats");
  assert.equal(full.sent.length, 1);
});

test("turned off it remembers nothing more, keeps the list, and hooks only once", () => {
  const env = load();
  env.ctx.initRecentSearches();
  const hookedSend = env.window.XMLHttpRequest.prototype.send;
  env.search("one");
  env.ctx.destroyRecentSearches();
  env.search("two");
  assert.deepEqual(env.list(), ["one"]);
  env.ctx.initRecentSearches();
  assert.equal(env.window.XMLHttpRequest.prototype.send, hookedSend);
  env.search("three");
  assert.deepEqual(env.list(), ["three", "one"]);
});

test("an entry closes the list and searches again; the last entry clears", () => {
  const env = load({ store: { [KEY]: '["cats","jazz"]' } });
  env.ctx.showRecentSearches();
  const items = plain(env.modals[0].items);
  assert.deepEqual(items.map((i) => i.title), ["cats", "jazz", "recentSearches.clear"]);
  assert.deepEqual(items[0].commands, [
    { signalAction: { signal: "POPUP_BACK" } },
    { searchEndpoint: { query: "cats" } },
  ]);
  assert.equal(items[2].commands[0].customAction.action, "AXO_RECENT_SEARCHES_CLEAR");
  env.ctx.clearRecentSearches();
  assert.deepEqual(env.store, {});
  assert.deepEqual(env.toasts, ["recentSearches.cleared"]);
});

test("an empty list says why, and a failed clear is not reported as done", () => {
  const on = load();
  on.ctx.showRecentSearches();
  assert.deepEqual(plain(on.modals[0].items), [{ message: "recentSearches.empty" }]);
  const off = load({ enabled: false });
  off.ctx.showRecentSearches();
  assert.deepEqual(plain(off.modals[0].items), [{ message: "recentSearches.off" }]);
  const locked = load({ locked: true, store: { [KEY]: '["cats"]' } });
  locked.ctx.clearRecentSearches();
  assert.deepEqual(locked.toasts, ["recentSearches.clearFailed"]);
});

test("the searches stay out of the logs and the synced settings", () => {
  const env = load();
  env.ctx.initRecentSearches();
  env.search("private words");
  env.xhr(SEARCH, "private words {");
  env.ctx.showRecentSearches();
  env.ctx.clearRecentSearches();
  assert.deepEqual(env.logs, []);

  // Only the switch is a setting, so the phone page and the exports never get the list.
  const settings = JSON.parse(read("config-schema.json")).defaults;
  assert.equal(settings.enableRecentSearches, false);
  assert.deepEqual(Object.keys(settings).filter((key) => /recentSearch/i.test(key)), ["enableRecentSearches"]);
  for (const file of ["mods/features/standaloneDiagnostics.js", "mods/features/webConfig.js", "mods/features/syslogRelay.js", "service/diagnosticsPage.js"]) {
    assert.ok(!/recentSearches/i.test(read(file)), file);
  }
});

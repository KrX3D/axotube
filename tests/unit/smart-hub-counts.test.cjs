"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");

const ROOT = path.resolve(__dirname, "..", "..");

// One bundle, so the modules share their state as they do in the app.
function loadModules() {
  const result = esbuild.buildSync({
    stdin: {
      contents:
        'export * from "./mods/platforms/tizen/smartHubPreview.js"; export * from "./mods/platforms/tizen/smartHubCounts.js";',
      resolveDir: ROOT,
    },
    bundle: true,
    format: "cjs",
    target: "es2020",
    write: false,
  });
  const mod = { exports: {} };
  vm.runInThisContext("(function(module, exports){\n" + result.outputFiles[0].text + "\n})")(mod, mod.exports);
  return mod.exports;
}

const api = loadModules();
const pad = (prefix, n) => (prefix + "00000000000").slice(0, 9) + String(n).padStart(2, "0");
const video = (n, prefix = "vid") => ({
  contentType: "TILE_CONTENT_TYPE_VIDEO",
  onSelectCommand: { watchEndpoint: { videoId: pad(prefix, n) } },
  metadata: { tileMetadataRenderer: { title: { simpleText: prefix + n } } },
});
const playlist = (n) => ({
  contentType: "TILE_CONTENT_TYPE_PLAYLIST",
  onSelectCommand: { browseEndpoint: { browseId: "VLPL" + pad("list", n) } },
  metadata: { tileMetadataRenderer: { title: { simpleText: "list" + n } } },
});

function start(t, config = {}, queued = 0) {
  const h = { now: 1e12, sent: [], listener: null };
  let visit = null;
  const settings = { enableTizenSmartHubPreview: true, ...config };
  api.initTizenSmartHubPreview({
    window: { queuedVideos: { videos: Array.from({ length: queued }, (_, i) => ({ tileRenderer: video(i, "queue") })) } },
    configRead: (key) => settings[key],
    configChangeEmitter: { addEventListener: (_, fn) => { h.listener = fn; }, removeEventListener() {} },
    registerNodeVisitor: (_types, fn) => { visit = fn; return () => {}; },
    playerController: null,
    getCurrentPlayer: () => null,
    getHostBridge: () => null,
    fetch: (_url, init) => { h.sent.push(JSON.parse(init.body)); return Promise.resolve(); },
    now: () => h.now,
  });
  t.after(() => api.destroyTizenSmartHubPreview());
  h.feed = (nodes, browseId) => nodes.forEach((n) => visit(n, { key: "tileRenderer", meta: { browseId } }));
  h.set = (key, value) => { settings[key] = value; h.listener({ detail: { key, value } }); };
  h.row = () => {
    api.publishSmartHubPreview({ force: true });
    const out = {};
    for (const s of h.sent[h.sent.length - 1].sections) out[s.title] = s.tiles.map((x) => x.title);
    return out;
  };
  return h;
}
const many = (fn, n) => Array.from({ length: n }, (_, i) => fn(i));
const SHARED = "Subscriptions & Playlists";

test("defaults keep the row as it was: 4, the first 12 of the shared section, 12", (t) => {
  const h = start(t, {}, 8);
  h.feed(many((i) => video(i, "sub"), 9), "FEsubscriptions");
  h.feed(many(playlist, 9), "FElibrary");
  h.feed(many((i) => video(i, "rec"), 15), "FEtopics");
  const row = h.row();
  assert.equal(row["Continue Watching"].length, 4);
  assert.deepEqual(row[SHARED], many((i) => "sub" + i, 9).concat(["list0", "list1", "list2"]));
  assert.equal(row.Recommended.length, 12);
});

test("subscriptions and playlists are counted separately, whichever loaded first", (t) => {
  const h = start(t, { smartHubSubscriptionCount: 2, smartHubPlaylistCount: 3 });
  h.feed(many((i) => video(i, "sub"), 20), "FEsubscriptions");
  h.feed(many(playlist, 20), "FElibrary");
  assert.deepEqual(h.row()[SHARED], ["sub0", "sub1", "list0", "list1", "list2"]);
});

test("a lowered playlist count does not take places from 12 subscriptions", (t) => {
  const h = start(t, { smartHubPlaylistCount: 3 });
  h.feed(many((i) => video(i, "sub"), 20), "FEsubscriptions");
  h.feed(many(playlist, 20), "FElibrary");
  const titles = h.row()[SHARED];
  assert.equal(titles.filter((x) => x.startsWith("sub")).length, 12);
  assert.equal(titles.filter((x) => x.startsWith("list")).length, 3);
});

test("a subscription video that carries a playlist id counts as a subscription", (t) => {
  const h = start(t, { smartHubPlaylistCount: 0 });
  const node = video(1, "sub");
  node.onSelectCommand.watchEndpoint.playlistId = "PLsomeplaylist1";
  h.feed([node, playlist(1)], "FEsubscriptions");
  assert.deepEqual(h.row()[SHARED], ["sub1"]);
});

test("0 hides a kind, and Continue Watching can go above 4", (t) => {
  const h = start(t, { smartHubContinueCount: 6, smartHubRecommendedCount: 0, smartHubSubscriptionCount: 0 }, 8);
  h.feed(many((i) => video(i, "sub"), 3), "FEsubscriptions");
  h.feed(many((i) => video(i, "rec"), 3), "FEtopics");
  const row = h.row();
  assert.deepEqual(Object.keys(row), ["Continue Watching"]);
  assert.equal(row["Continue Watching"].length, 6);
});

test("with every kind at 0 an empty row replaces the old one", (t) => {
  const h = start(t, {
    smartHubContinueCount: 0, smartHubSubscriptionCount: 0, smartHubPlaylistCount: 0, smartHubRecommendedCount: 0,
  }, 3);
  assert.equal(api.publishSmartHubPreview({}).published, true);
  assert.deepEqual(h.sent, [{ sections: [] }]);
});

test("counts outside the range or unreadable fall back safely", () => {
  const read = (v) => api.readSmartHubCounts(() => v);
  assert.equal(read(99).recommended, 12);
  assert.equal(read(-1).recommended, 0);
  assert.equal(read("5").recommended, 5);
  for (const bad of [undefined, null, "", "x", true, NaN]) assert.equal(read(bad).continueWatching, 4);
});

test("publishing inside the 10 minutes is refused and says how long is left", (t) => {
  const h = start(t, {}, 2);
  assert.equal(api.publishSmartHubPreview({}).published, true);
  h.now += 60 * 1000;
  const second = api.publishSmartHubPreview({});
  assert.equal(second.reason, "throttled");
  assert.equal(second.retryInMs, 9 * 60 * 1000);
});

test("count changes are sent once, after the choices settle or the window ends", () => {
  const timers = [];
  const results = [{ published: false, reason: "throttled", retryInMs: 540000 }, { published: true }];
  let calls = 0;
  const pub = api.createCountChangePublisher(() => results[calls++], (fn, ms) => {
    const timer = { fn, ms, live: true };
    timers.push(timer);
    return () => { timer.live = false; };
  });
  pub.changed();
  pub.changed();
  assert.deepEqual(timers.map((x) => x.live), [false, true]);
  timers[1].fn();
  assert.equal(timers[2].ms, 540000);
  timers[2].fn();
  assert.equal(calls, 2);
  assert.equal(timers.length, 3);
  pub.changed();
  pub.cancel();
  assert.equal(timers[3].live, false);
});

test("a count setting change reaches the row, other settings do not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const h = start(t, {}, 6);
  h.set("videoSpeed", 2);
  t.mock.timers.tick(60000);
  assert.equal(h.sent.length, 0);
  h.set("smartHubContinueCount", 2);
  t.mock.timers.tick(60000);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].sections[0].tiles.length, 2);
});

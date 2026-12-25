// Hide duplicate videos: the first tile stays, later ones go, emptied rows are
// dropped, continuations never come back empty, AxoTube's own rows don't count.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");
const { loadBundle } = require("../helpers/adblockBundle.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const vid = (name) => (name + "___________").slice(0, 11);
const tile = (name) => ({ tileRenderer: { contentId: vid(name), contentType: "TILE_CONTENT_TYPE_VIDEO" } });
const lockup = (name) => ({ lockupViewModel: { contentId: vid(name), contentType: "LOCKUP_CONTENT_TYPE_VIDEO" } });
const shelf = (...items) => ({ shelfRenderer: { content: { horizontalListRenderer: { items } } } });
const surface = (contents) => ({ tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents } } } });
const browse = (contents, browseId) => ({
  responseContext: {
    serviceTrackingParams: [{ service: "GFEEDBACK", params: [{ key: "browse_id", value: browseId || "FEwhat_to_watch" }] }],
  },
  contents: { tvBrowseRenderer: { content: surface(contents) } },
});
const more = (contents) => ({ continuationContents: { sectionListContinuation: { contents } } });
const moreRow = (...items) => ({ continuationContents: { horizontalListContinuation: { items } } });
const moreGrid = (...items) => ({ continuationContents: { gridContinuation: { items } } });

const idOf = (item) => (item.tileRenderer || item.lockupViewModel || {}).contentId || Object.keys(item)[0];
const rows = (contents) =>
  contents.map((s) => (s.shelfRenderer ? Array.from(s.shelfRenderer.content.horizontalListRenderer.items, idOf) : Object.keys(s)[0]));
const ids = (...lists) => lists.map((list) => list.map(vid));
const plain = (v) => JSON.parse(JSON.stringify(v));

function session(settings, hash) {
  const { filters, ctx } = loadBundle(Object.assign({ enableAdBlock: true, enableShorts: true, hideDuplicateVideos: true }, settings));
  ctx.location = { hash: hash || "" };
  return {
    go(next) { ctx.location.hash = next; },
    run(json) {
      filters[0](json, JSON.stringify(json));
      return json;
    },
    page(contents, browseId) {
      return plain(rows(this.run(browse(contents, browseId)).contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents));
    },
    more(contents) {
      return plain(rows(this.run(more(contents)).continuationContents.sectionListContinuation.contents));
    },
  };
}

test("off by default: nothing is removed", () => {
  const manifest = require("../../settings-manifest.json");
  assert.equal(manifest.settings.hideDuplicateVideos.default, false);
  const s = session({ hideDuplicateVideos: false });
  assert.deepEqual(s.page([shelf(tile("a")), shelf(tile("a"))]), ids(["a"], ["a"]));
});

test("the first tile stays, later ones go, an emptied row is dropped", () => {
  const s = session();
  assert.deepEqual(
    s.page([shelf(tile("a"), tile("b"), tile("a")), shelf(lockup("a"), tile("b")), shelf(tile("b"), lockup("c"))]),
    ids(["a", "b"], ["c"]),
  );
});

test("a row YouTube sent empty and tiles that are not videos stay", () => {
  const mix = { tileRenderer: { onSelectCommand: { watchEndpoint: { videoId: vid("a"), playlistId: "RDx" } } } };
  const channel = { tileRenderer: { contentId: "UCxxxxxxxxxxxxxxxxxxxxxx", contentType: "TILE_CONTENT_TYPE_CHANNEL" } };
  const s = session();
  const out = s.run(browse([shelf(tile("a")), shelf(), shelf(mix, mix), shelf(channel), shelf(channel)]));
  const list = out.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;
  assert.deepEqual(plain(list.map((x) => x.shelfRenderer.content.horizontalListRenderer.items.length)), [1, 0, 2, 1, 1]);
});

test("an ad or Shorts tile that is removed does not count as the first one", () => {
  const short = tile("a");
  short.tileRenderer.onSelectCommand = { reelWatchEndpoint: { videoId: vid("a") } };
  const s = session({ enableShorts: false });
  assert.deepEqual(s.page([shelf(short, tile("b")), shelf(tile("a"))]), ids(["b"], ["a"]));
});

test("continuations remember the page, and are never emptied", () => {
  const s = session();
  s.page([shelf(tile("a"), tile("b"))]);
  assert.deepEqual(s.more([shelf(tile("a"), tile("c")), shelf(tile("b"))]), ids(["c"]));
  assert.deepEqual(s.more([shelf(tile("a"), tile("b")), shelf(tile("c"))]), ids(["a"]));
  assert.deepEqual(plain(s.run(moreRow(tile("a"), tile("d"))).continuationContents.horizontalListContinuation.items.map(idOf)), [vid("d")]);
  assert.deepEqual(plain(s.run(moreRow(tile("a"), tile("b"))).continuationContents.horizontalListContinuation.items.map(idOf)), [vid("a")]);
  assert.deepEqual(plain(s.run(moreGrid(tile("d"), tile("b"))).continuationContents.gridContinuation.items.map(idOf)), [vid("d")]);
});

test("loading a page again starts over, and another page's ids don't count", () => {
  const s = session();
  assert.deepEqual(s.page([shelf(tile("a"))]), ids(["a"]));
  assert.deepEqual(s.page([shelf(tile("a"))]), ids(["a"]));
  s.go("#/browse?c=UCabc");
  assert.deepEqual(s.more([shelf(tile("a"), tile("b"))]), ids(["a", "b"]));
});

test("the first response of a page may arrive before its address", () => {
  const s = session({}, "#/watch?v=x");
  assert.deepEqual(s.page([shelf(tile("a")), shelf(tile("a"), tile("b"))], "FEsubscriptions"), ids(["a"], ["b"]));
  s.go("#/browse?c=FEsubscriptions");
  assert.deepEqual(s.more([shelf(tile("a"), tile("c"))]), ids(["c"]));
});

test("the watch page and playlists are left alone", () => {
  const s = session({}, "#/watch?v=x");
  assert.deepEqual(s.more([shelf(tile("a"), tile("a"))]), ids(["a", "a"]));
  const next = s.run({
    contents: { singleColumnWatchNextResults: { pivot: { sectionListRenderer: { contents: [shelf(tile("a"), tile("a"))] } } } },
  });
  assert.deepEqual(plain(rows(next.contents.singleColumnWatchNextResults.pivot.sectionListRenderer.contents)), ids(["a", "a"]));
  for (const id of ["VLPLabc", "VLWL", "FEmy_youtube"]) {
    s.go("#/browse?c=" + id);
    assert.deepEqual(s.page([shelf(tile("a"), tile("a"))], id), ids(["a", "a"]), id);
    assert.deepEqual(s.more([shelf(tile("a"), tile("a"))]), ids(["a", "a"]), id);
  }
});

test("search results are covered", () => {
  const s = session({}, "#/search?q=x");
  const out = s.run({ contents: { sectionListRenderer: { contents: [shelf(tile("a")), shelf(tile("a"), tile("b"))] } } });
  assert.deepEqual(plain(rows(out.contents.sectionListRenderer.contents)), ids(["a"], ["b"]));
  assert.deepEqual(s.more([shelf(tile("b"), tile("c"))]), ids(["c"]));
});

test("tabs are separate pages; continuations belong to the selected one", () => {
  const s = session({}, "#/browse?c=FEsubscriptions");
  const tab = (selected, contents) => ({ tabRenderer: { selected, content: surface(contents) } });
  const tabs = [tab(true, [shelf(tile("a"), tile("a"))]), tab(false, [shelf(tile("a"), tile("b"))])];
  const json = browse([], "FEsubscriptions");
  json.contents.tvBrowseRenderer.content = { tvSecondaryNavRenderer: { sections: [{ tvSecondaryNavSectionRenderer: { tabs } }] } };
  s.run(json);
  const listOf = (t) => plain(rows(t.tabRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents));
  assert.deepEqual(tabs.map(listOf), [ids(["a"]), ids(["a", "b"])]);
  assert.deepEqual(s.more([shelf(tile("a"), tile("b"))]), ids(["b"]));
  // A tab opened later starts over.
  const later = s.run({
    continuationContents: { tvSurfaceContentContinuation: { content: { gridRenderer: { items: [tile("a"), tile("a"), tile("b")] } } } },
  });
  assert.deepEqual(plain(later.continuationContents.tvSurfaceContentContinuation.content.gridRenderer.items.map(idOf)), ["a", "b"].map(vid));
});

test("the real Continue Watching and Rewatch rows neither lose tiles nor hide the original", async () => {
  const settings = {
    hideDuplicateVideos: true, separateWatchedShelf: true, watchedVideosMode: "dim",
    hideWatchedVideosThreshold: 80, enableContinueWatchingShelf: true,
  };
  const built = await esbuild.build({
    stdin: {
      contents: [
        'export { hideDuplicateVideos } from "./mods/features/duplicateVideoHider.js";',
        'export { applySeparateWatchedShelf } from "./mods/features/hideWatchedVideos.js";',
        'export { buildContinueWatchingShelf } from "./mods/features/continueWatchingShelf.js";',
      ].join("\n"),
      resolveDir: ROOT,
    },
    bundle: true, write: false, format: "cjs", logLevel: "silent",
    plugins: [{
      name: "stub-config",
      setup(b) {
        b.onResolve({ filter: /\/config\.js$/ }, () => ({ path: "config", namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export var configRead = function (k) { return SETTINGS[k]; }; export function configWrite() {}" +
            " export var nativeJSONParse = JSON.parse; export var nativeJSONStringify = JSON.stringify;" +
            " export var configChangeEmitter = { addEventListener() {}, removeEventListener() {} };",
        }));
      },
    }],
  });
  const mod = { exports: {} };
  const ctx = vm.createContext({ module: mod, exports: mod.exports, SETTINGS: settings, location: { hash: "" }, console, setTimeout, clearTimeout });
  ctx.window = ctx;
  vm.runInContext(built.outputFiles[0].text, ctx);
  const api = mod.exports;

  const watched = tile("a");
  watched.tileRenderer.header = {
    tileHeaderRenderer: { thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 95 } }] },
  };
  const json = browse([shelf(tile("x")), shelf(tile("b"), watched), shelf(tile("a"), tile("c"))]);
  const contents = json.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents;
  assert.equal(api.applySeparateWatchedShelf(contents, json), true);
  const cw = api.buildContinueWatchingShelf([{ videoId: vid("b"), title: "b", currentTime: 50, duration: 100 }]);
  assert.ok(cw);
  contents.unshift(cw);
  api.hideDuplicateVideos(json);
  assert.deepEqual(plain(rows(contents)), ids(["b"], ["x"], ["a"], ["b", "a"], ["c"]));
});
